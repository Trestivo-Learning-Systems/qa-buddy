import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withIssueLock } from './coordination.mjs';
import { runSession } from './codex-session.mjs';
import { verifyCandidate } from './test-gate.mjs';
import { publishCandidate } from './publish-codex.mjs';

const exec = promisify(execFile);
const origin = 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git';
async function git(cwd, ...args) {
  const { stdout } = await exec('git', ['-c', 'http.version=HTTP/1.1', ...args], {
    cwd,
    timeout: 90000,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0' },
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

export async function reviewIssue(
  { report, inbox, env, deadline = Date.now() + 42 * 60000 },
  {
    clone = checkout,
    session = runSession,
    check = inspect,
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
      await writeFile(join(inbox, report.id + '.codex.json'), JSON.stringify(audit) + '\n', { mode: 0o600 });
    };
    const hold = (reason) => ({ status: 'needs-review', reason });
    try {
      await record('checkout');
      const base = (audit.base = await clone(root, cwd));
      // The relay lease is finite. Leave time for CI, publication and resolution.
      const workUntil = deadline - 9 * 60000;
      const attempts = (audit.attempts = []);
      let feedback, files;
      for (let number = 1; number <= 3; number++) {
        if (workUntil - Date.now() < 60000) {
          await record('held');
          return hold('Insufficient lease time for another verified attempt.');
        }
        const attempt = { number };
        attempts.push(attempt);
        delete audit.reviewer;
        delete audit.author;
        await record(number === 1 ? 'implementation' : 'correction');
        attempt.author = audit.author = await session({
          cwd,
          report,
          feedback,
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
            deadline: Math.min(workUntil, Date.now() + 5 * 60000),
          });
          if (audit.reviewer.decision === 'approved') break;
          feedback = { reviewFindings: audit.reviewer.summary };
        }
        attempt.feedback = feedback;
        if (number === 3) {
          await record('held');
          return hold('Correction limit reached without passing tests and independent approval.');
        }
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
      return { status: 'ready', release, reason: 'Verified GitHub release.' };
    } catch (error) {
      // Store only diagnostic codes, never raw shell output or report content.
      if (Number.isInteger(error.code)) audit.exitCode = error.code;
      if (error.support || error.supportGate) audit.failure = error.message.slice(0, 240);
      const stage = audit.stage;
      await record(stage + '-failed');
      return hold('Codex workflow incomplete at ' + stage + '. Check the private review record and GitHub.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
