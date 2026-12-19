import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, lstat, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueFingerprint, withIssueLock } from './coordination.mjs';
import { runSession } from './codex-session.mjs';
import { verifyCandidate } from './test-gate.mjs';
import { publishCandidate } from './publish-codex.mjs';

const exec = promisify(execFile);
const origin = 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git';
const git = (cwd, ...args) => runGit(cwd, {}, args);
async function runGit(cwd, options, args) {
  const { stdout } = await exec('git', ['-c', 'http.version=HTTP/1.1', ...args], {
    cwd,
    timeout: 90000,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0', ...options },
  });
  return stdout.trimEnd();
}
async function checkout(root, cwd) {
  await git(root, 'clone', '--single-branch', '--branch', 'main', '--no-tags', origin, cwd);
  if ((await git(cwd, 'branch', '--show-current')) !== 'main') throw Error('Expected main.');
  return git(cwd, 'rev-parse', 'HEAD');
}

// Keep the publisher, credentials and automation outside the candidate's control.
export async function inspect(cwd, base) {
  await git(cwd, 'diff', '--check', base);
  const paths = [
    ...new Set(
      (
        (await git(cwd, 'diff', '--name-only', '--no-renames', '-z', base)) +
        '\0' +
        (await git(cwd, 'ls-files', '--others', '-z'))
      )
        .split('\0')
        .filter(Boolean),
    ),
  ];
  for (const path of paths) {
    if (
      !/^[\w./ @+-]+$/.test(path) ||
      path.trim() !== path ||
      /^(?:\.git|\.codex|\.gitleaks|\.env|artifacts\/|node_modules\/|AGENTS\.md$|scripts\/(?:support\/|check-release\.mjs))|(?:^|\/)\.(?:git|env|npmrc)/i.test(
        path,
      )
    )
      throw Error('Unsafe candidate.');
    let parent = cwd;
    for (const part of path.split('/')) {
      parent = join(parent, part);
      const entry = await lstat(parent).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (entry && !entry.isFile() && !entry.isDirectory()) throw Error('Unsafe candidate entry.');
    }
  }
  if (!paths.length) throw Error('Empty candidate.');
  return paths.sort();
}

// Carry a rejected diff across relay leases without preserving a mutable Git
// checkout. A separate index keeps new files unstaged for the next gate.
async function checkpoint({ cwd, base, root, report, audit, resume }) {
  const additions = (await git(cwd, 'ls-files', '--others', '--exclude-standard', '-z'))
    .split('\0')
    .filter(Boolean);
  const index = { GIT_INDEX_FILE: join(root, 'checkpoint.index') };
  await runGit(cwd, index, ['read-tree', base]);
  if (additions.length) await runGit(cwd, index, ['add', '--intent-to-add', '--', ...additions]);
  const path = join(root, 'pending.patch');
  await runGit(cwd, index, [
    'diff',
    '--binary',
    '--no-ext-diff',
    '--no-textconv',
    '--output=' + path,
    base,
    '--',
  ]);
  const patch = await readFile(path, 'base64');
  if (!patch) throw Error('No changes to resume.');
  const data = { fingerprint: issueFingerprint(report), base, patch, attempts: audit.attempts };
  await writeFile(resume + '.tmp', JSON.stringify(data), { mode: 0o600 });
  await rename(resume + '.tmp', resume);
}

async function restore({ cwd, base, root, report, resume, audit }) {
  const data = await readFile(resume, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!data) return [];
  const prior = JSON.parse(data);
  if (prior.fingerprint !== issueFingerprint(report)) throw Error('Resume identity changed.');
  if (prior.base !== base) {
    // Only carry work forward across a fast-forward that left every
    // candidate path alone. Count both sides of upstream renames.
    if (!/^[a-f0-9]{40}$/.test(prior.base)) throw Error('Invalid checkpoint base.');
    const ancestor = await git(cwd, 'merge-base', '--is-ancestor', prior.base, base).then(
      () => true,
      () => false,
    );
    const upstream =
      ancestor &&
      new Set(
        (await git(cwd, 'diff', '--no-renames', '--name-only', '-z', prior.base, base, '--')).split('\0'),
      );
    const paths = prior.attempts.at(-1)?.files;
    if (!ancestor || !paths?.length || paths.some((path) => upstream.has(path))) {
      audit.superseded = { base: prior.base, attempts: prior.attempts.length };
      await rename(resume, resume + '.' + prior.base + '.superseded');
      return [];
    }
    audit.carriedFrom = prior.base;
  }
  const path = join(root, 'pending.patch');
  await writeFile(path, Buffer.from(prior.patch, 'base64'), { mode: 0o600 });
  await git(cwd, 'apply', '--binary', path);
  const paths = await inspect(cwd, base);
  if (JSON.stringify(paths) !== JSON.stringify(prior.attempts.at(-1)?.files))
    throw Error('Checkpoint files changed.');
  return prior.attempts;
}

export async function reviewIssue(
  { report, inbox, env, deadline = Date.now() + 42 * 60000 },
  {
    now = Date.now,
    clone = checkout,
    session = runSession,
    check = inspect,
    save = checkpoint,
    verify = verifyCandidate,
    publish = publishCandidate,
  } = {},
) {
  return withIssueLock({ report, inbox }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'qa-buddy-issue-'));
    const cwd = join(root, 'source');
    const audit = { id: report.id, started: new Date().toISOString() };
    const record = async (stage) => {
      audit.stage = stage;
      audit.updated = new Date().toISOString();
      const path = join(inbox, report.id + '.codex.json');
      await writeFile(path + '.tmp', JSON.stringify(audit) + '\n', { mode: 0o600 });
      await rename(path + '.tmp', path);
    };
    const hold = (reason) => ({ status: 'needs-review', reason });
    try {
      await record('checkout');
      const base = (audit.base = await clone(root, cwd));
      // The relay lease is finite. Leave time for CI, publication and resolution.
      const workUntil = deadline - 9 * 60000;
      const resume = join(inbox, report.id + '.pending.json');
      const context = { root, cwd, base, report, audit, resume };
      const attempts = (audit.attempts = await restore(context));
      let feedback =
          attempts.at(-1)?.feedback ??
          (attempts.length
            ? { interrupted: 'Recheck the saved candidate before resubmitting it for full verification.' }
            : undefined),
        files;
      for (let number = attempts.length + 1; ; number++) {
        // Allow a correction, isolated tests and review to complete before CI.
        if (feedback && workUntil - now() < 15 * 60000) {
          await record('awaiting-next-lease');
          return {
            deferred: true,
            reason: 'Corrections saved for the next claim.',
            attempts: attempts.length,
          };
        }
        const history = attempts
          .slice(-5, -1)
          .map((prior) => prior.feedback)
          .filter(Boolean);
        const attempt = { number, started: new Date().toISOString() };
        attempts.push(attempt);
        delete audit.reviewer;
        delete audit.author;
        await record(number === 1 ? 'implementation' : 'correction');
        attempt.author = audit.author = await session({
          cwd,
          report,
          feedback: feedback && {
            ...feedback,
            ...(history.length ? { recentFindings: history } : {}),
            ...(audit.carriedFrom ? { baseChanged: true } : {}),
          },
          directory: join(root, 'author-' + number),
          deadline: Math.min(workUntil, Date.now() + (number === 1 ? 20 : 8) * 60000),
        });
        if (audit.author.decision !== 'candidate') {
          await record('no-candidate');
          return hold(
            audit.author.decision === 'already-fixed'
              ? 'Already addressed on main.'
              : 'Codex requested review.',
          );
        }
        await record('inspection');
        files = attempt.files = audit.files = await check(cwd, base);
        // An interrupted test/review must not destroy hours of prior work.
        // Checkpoint only inspected source, never a partial author session.
        await save(context);
        await record('tests');
        const gate = await verify({ cwd, base, deadline: workUntil });
        if (!gate.ok) {
          if (!gate.failures?.length) throw Error('Unverified candidate.');
          feedback = { failedTests: gate.failures };
        } else {
          if (JSON.stringify([...gate.files].sort()) !== JSON.stringify(files))
            throw Error('Unverified files.');
          attempt.testsPassed = true;
          await record('independent-review');
          attempt.reviewer = audit.reviewer = await session({
            cwd,
            report,
            review: true,
            testsPassed: true,
            directory: join(root, 'review-' + number),
            deadline: Math.min(workUntil, Date.now() + (files.length >= 15 ? 10 : 5) * 60000),
          });
          if (audit.reviewer.decision === 'approved') break;
          if (!audit.reviewer.summary?.trim()) {
            await record('held');
            return hold('No actionable review feedback.');
          }
          feedback = { reviewFindings: audit.reviewer.summary };
        }
        attempt.feedback = feedback;
        await save(context);
      }
      if (env.QA_BUDDY_SUPPORT_AUTOFIX !== '1' || env.QA_BUDDY_SUPPORT_PUBLISH !== '1') {
        await record('dry-run');
        return hold('Automatic publication disabled.');
      }
      await record('publication');
      const release = (audit.release = await publish({
        cwd,
        base,
        allowedPaths: files,
        issueId: report.id,
        deadline,
      }));
      await record('published');
      await rm(resume, { force: true }).catch(() => {});
      return { status: 'ready', release, reason: 'Verified GitHub release.' };
    } catch (error) {
      // Store only diagnostic codes, never raw shell output or report content.
      if (Number.isInteger(error.code)) audit.exitCode = error.code;
      if (error.support || error.supportGate) audit.failure = error.message.slice(0, 240);
      const stage = audit.stage;
      if (error.retryReview && ['implementation', 'correction', 'independent-review'].includes(stage)) {
        await record(stage + '-interrupted');
        return { deferred: true, reason: 'Session interrupted.', attempts: audit.attempts.length };
      }
      await record(stage + '-failed');
      return hold('Codex workflow incomplete at ' + stage + '. Check the private review record and GitHub.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
