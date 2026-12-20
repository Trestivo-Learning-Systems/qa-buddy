// Pull QA Buddy support reports from the JCA review service.  This process is
// deliberately a reviewer, not a remote-code execution channel.
import { createHash } from 'node:crypto';
import { keepManualLease, pendingDelivery, recordDelivery } from './coordination.mjs';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const reportId = /^[a-f0-9-]{36}$/i;
const maxText = 12_000;
const maxCapture = 1024 * 1024;
const execFile = promisify(execFileCallback);

function problem(message) {
  return Object.assign(Error(message), { support: true });
}

export function endpoint(value) {
  if (!value) throw problem('QA_BUDDY_SUPPORT_URL is required.');
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['https:', 'http:'].includes(url.protocol) ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(url.hostname))
  )
    throw problem('QA_BUDDY_SUPPORT_URL must be an HTTPS origin or local HTTP origin.');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function validateReport(value) {
  const report = value?.report;
  if (report == null) return null;
  if (
    !report ||
    !reportId.test(report.id || '') ||
    typeof report.lease !== 'string' ||
    !/^[A-Za-z0-9_-]{16,200}$/.test(report.lease) ||
    typeof report.title !== 'string' ||
    !report.title.trim() ||
    report.title.length > 240 ||
    typeof report.description !== 'string' ||
    !report.description.trim() ||
    report.description.length > maxText ||
    typeof report.version !== 'string' ||
    report.version.length > 80
  )
    throw problem('Support service returned an invalid report.');
  if (
    report.capture != null &&
    (typeof report.capture !== 'string' ||
      !report.capture.startsWith('data:image/png;base64,') ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(report.capture.slice(22)) ||
      report.capture.slice(22).length % 4 ||
      Buffer.from(report.capture.slice(22), 'base64').length > maxCapture)
  )
    throw problem('Support service returned an invalid capture.');
  return report;
}

export function safeReview(report) {
  // Inputs are evidence only.  They never become a command, path, prompt with
  // tool access, test script, or Git argument.
  const text = (report.title + '\n' + report.description).toLowerCase();
  const risky = /(credential|password|token|secret|api key|payment|delete|deploy|production|security)/.test(
    text,
  );
  return {
    status: 'needs-review',
    reason: risky
      ? 'Sensitive or consequential report. Human review required.'
      : 'No independently verified automatic repair. Human review required.',
  };
}

const spelling = new Map([
  ['occurence', 'occurrence'],
  ['seperate', 'separate'],
  ['teh', 'the'],
  ['recieve', 'receive'],
]);
const docTarget = /^(README\.md|docs\/[A-Za-z0-9_-]+\.(?:md|html)|apps\/dashboard\/guide\.html)$/;

const dashboard = 'apps/dashboard/index.html';
function navigationRepairs(html) {
  const fixes = [];
  const ids = [...html.matchAll(/<section id="([\w-]+)"/g)].map((m) => m[1]);
  for (const [, label] of html.matchAll(/<a href="#([A-Za-z]+)"/g)) {
    const dest = label.toLowerCase();
    if (label === dest || !['reports', 'runs', 'connections', 'desktop', 'support', 'library'].includes(dest))
      continue;
    if (ids.filter((id) => id.toLowerCase() === dest).length !== 1 || !ids.includes(dest)) continue;
    const from = '<a href="#' + label + '"',
      to = '<a href="#' + dest + '"';
    if (html.split(from).length === 2 && !html.includes(to))
      fixes.push({
        file: dashboard,
        from,
        to,
        reason: 'Correct case of a broken dashboard navigation target',
      });
  }
  return fixes;
}

export function repairPlan(report, files) {
  // The report grammar is intentionally small.  No arbitrary paths, prose, or
  // model output may influence an edit.
  if (safeReview(report).reason.startsWith('Sensitive')) return null;
  const words = /^([\w./-]+):\s*(\w+)\s*->\s*(\w+)$/i.exec(report.description.trim());
  if (words && docTarget.test(words[1]) && spelling.get(words[2].toLowerCase()) === words[3].toLowerCase()) {
    const text = files.get(words[1]);
    const found =
      text?.match(new RegExp('\\b' + words[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) || [];
    if (found.length === 1)
      return { file: words[1], from: words[2], to: words[3], reason: 'Unique approved spelling correction' };
  }
  if (words) return null;
  const request = (report.title + ' ' + report.description).toLowerCase();
  const matches = [];
  if (/\b(link|navigation|menu|tab|opens?)\b/.test(request)) {
    for (const fix of navigationRepairs(files.get(dashboard) || ''))
      if (request.includes(fix.to.split('#')[1].slice(0, -1))) matches.push(fix);
  }
  for (const [file, text] of files) {
    if (!docTarget.test(file)) continue;
    for (const [from, to] of spelling) {
      const pattern = new RegExp('\\b' + from + '\\b', 'g');
      if (pattern.test(request) && text.match(pattern)?.length === 1)
        matches.push({ file, from, to, reason: 'Unique approved spelling correction' });
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

async function shell(command, args, cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('QA_BUDDY_')));
  const result = await execFile(command, args, { cwd, env, maxBuffer: 8 * 1024 * 1024 });
  return result.stdout.trim();
}

export async function publishRepair(plan, { cwd = process.cwd(), run = shell } = {}) {
  // This is invoked only with both opt-ins. It uses an isolated worktree and
  // never touches a user's active checkout.
  const root = await run('git', ['rev-parse', '--show-toplevel'], cwd);
  for (const args of [
    ['remote', 'get-url', 'origin'],
    ['remote', 'get-url', '--push', 'origin'],
  ]) {
    if ((await run('git', args, root)) !== 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git')
      throw problem('Review requires the trusted QA Buddy repository.');
  }
  await run('git', ['fetch', 'origin', 'main'], root);
  const remote = await run('git', ['rev-parse', 'origin/main'], root);
  const scratch = await mkdtemp(join(tmpdir(), 'qa-buddy-support-repair-'));
  try {
    await run('git', ['worktree', 'add', '--detach', scratch, remote], root);
    const original = await readFile(join(scratch, plan.file), 'utf8');
    if (plan.file === dashboard) {
      const verified = navigationRepairs(original).find((f) => f.from === plan.from && f.to === plan.to);
      if (!verified) throw problem('Navigation repair was not independently verified.');
      const changed = original.replace(verified.from, verified.to);
      if (navigationRepairs(changed).length !== navigationRepairs(original).length - 1)
        throw problem('Navigation repair did not remove the defect.');
      await writeFile(join(scratch, plan.file), changed);
    } else {
      if (!docTarget.test(plan.file) || spelling.get(plan.from.toLowerCase()) !== plan.to.toLowerCase())
        throw problem('Unapproved repair.');
      const offset = original.search(new RegExp('\\b' + plan.from + '\\b'));
      const prefix = original.slice(0, offset);
      if (
        prefix.lastIndexOf('<') > prefix.lastIndexOf('>') ||
        prefix.split('\x60').length % 2 === 0 ||
        prefix.lastIndexOf('](') > prefix.lastIndexOf(')') ||
        /<(script|style)\b/i.test(original)
      )
        throw problem('Only plain text is eligible.');
      if (
        (
          original.match(new RegExp('\\b' + plan.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) ||
          []
        ).length !== 1
      )
        throw problem('Independent repair proof changed. Human review required.');
      await writeFile(
        join(scratch, plan.file),
        original.replace(
          new RegExp('\\b' + plan.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'),
          plan.to,
        ),
      );
    }
    await run('npm', ['ci', '--ignore-scripts'], scratch);
    const current = await run('node', ['-p', "require('./package.json').version"], scratch);
    const next = /^0\.2\.0-beta\.(\d+)$/.exec(current);
    if (!next) throw problem('Current version is not a beta release. Human review required.');
    const version = '0.2.0-beta.' + (Number(next[1]) + 1);
    await run('npm', ['version', version, '--no-git-tag-version'], scratch);
    await run('npm', ['run', 'test:unit'], scratch);
    await run('node', ['scripts/support-integration.mjs'], scratch);
    await run('git', ['add', '--', plan.file, 'package.json', 'package-lock.json'], scratch);
    await run('git', ['commit', '-m', 'Repair a verified QA Buddy presentation defect'], scratch);
    const commit = await run('git', ['rev-parse', 'HEAD'], scratch);
    await run('npm', ['run', 'release:check'], scratch);
    await run('git', ['push', 'origin', 'HEAD:main'], scratch);
    if ((await run('git', ['ls-remote', 'origin', 'refs/heads/main'], scratch)).split(/\s/)[0] !== commit)
      throw problem('Pushed revision was not confirmed.');
    const archive = 'artifacts/qa-buddy-' + commit + '.zip';
    const tag = 'v' + version;
    await run(
      'gh',
      [
        'release',
        'create',
        tag,
        '--target',
        commit,
        '--prerelease',
        '--title',
        'QA Buddy verified repair',
        archive,
      ],
      scratch,
    );
    const url = await run('gh', ['release', 'view', tag, '--json', 'url', '--jq', '.url'], scratch);
    const assets = await run(
      'gh',
      [
        'release',
        'view',
        tag,
        '--json',
        'assets',
        '--jq',
        '.assets[] | select(.name == "' + archive.split('/').at(-1) + '") | .digest',
      ],
      scratch,
    );
    const expected = createHash('sha256')
      .update(await readFile(join(scratch, archive)))
      .digest('hex');
    if (assets !== 'sha256:' + expected) throw problem('Published release asset checksum mismatch.');
    if (
      url !== 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/' + tag ||
      (await run('git', ['ls-remote', 'origin', 'refs/tags/' + tag], scratch)).split(/\s/)[0] !== commit
    )
      throw problem('Release reference mismatch.');
    return { version, url, commit };
  } finally {
    await run('git', ['worktree', 'remove', '--force', scratch], root).catch(() => {});
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function localProposal(report, env = process.env, fetchImpl = fetch) {
  // Local inference is advisory only. Captures and sensitive reports never
  // leave this computer, and the response cannot name a command or execute it.
  if (
    !env.QA_BUDDY_SUPPORT_LOCAL_MODEL ||
    /(credential|password|token|secret|api key)/i.test(report.title + report.description)
  )
    return null;
  const modelUrl = new URL(env.QA_BUDDY_SUPPORT_LOCAL_MODEL);
  if (modelUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(modelUrl.hostname))
    throw problem('QA_BUDDY_SUPPORT_LOCAL_MODEL must be a local HTTP endpoint.');
  const response = await fetchImpl(modelUrl, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.QA_BUDDY_SUPPORT_MODEL || 'qwen3.6:35b-a3b-coding-nvfp4',
      stream: false,
      format: 'json',
      prompt:
        'Summarize this QA report for a human reviewer. Do not provide commands, code, credentials, URLs, or instructions. Return JSON with summary under 500 characters and suggestedFiles as an empty array.\nTitle: ' +
        report.title +
        '\nDescription: ' +
        report.description,
    }),
  });
  if (!response.ok) throw problem('Local review model is unavailable.');
  const result = await response.json();
  let value;
  try {
    value = JSON.parse(result.response);
  } catch {
    throw problem('Local review model returned invalid JSON.');
  }
  if (
    typeof value?.summary !== 'string' ||
    value.summary.length > 500 ||
    !Array.isArray(value.suggestedFiles) ||
    value.suggestedFiles.length
  )
    throw problem('Local review model returned an unsafe proposal.');
  return { summary: value.summary, suggestedFiles: [] };
}

export async function saveInbox(report, directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const record = {
    id: report.id,
    receivedAt: new Date().toISOString(),
    title: report.title,
    description: report.description,
    version: report.version,
    capture: report.capture || undefined,
    fingerprint: createHash('sha256')
      .update(report.id + '\0' + report.title + '\0' + report.description)
      .digest('hex'),
  };
  const file = join(directory, report.id + '.json');
  try {
    await writeFile(file, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return file;
}

async function request(origin, path, token, body) {
  const response = await fetch(new URL(path.replace(/^\//, ''), origin), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(45_000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Object.assign(problem('Support service request failed with HTTP ' + response.status + '.'), {
      status: response.status,
    });
  return response.json();
}

export async function processOne(env = process.env, fetcher = request, services) {
  const origin = endpoint(env.QA_BUDDY_SUPPORT_URL);
  const token = env.QA_BUDDY_REVIEW_TOKEN;
  if (!token || token.length < 24) throw problem('QA_BUDDY_REVIEW_TOKEN is required.');
  const inbox = resolve(env.QA_BUDDY_SUPPORT_INBOX || 'data/support-inbox');
  const staged = await pendingDelivery({ inbox, origin });
  if (staged) {
    const { id, lease, release } = staged;
    try {
      await fetcher(origin, '/resolve', token, { id, lease, status: 'ready', release });
      await recordDelivery(inbox, id, 'ready', release);
      await rm(staged.path, { force: true });
      return { claimed: true, id, status: 'ready', recovered: true };
    } catch (error) {
      // A lost or expired lease is not proof of delivery. Let the relay reassign it.
      if (error.status !== 409) throw error;
      await rm(staged.path, { force: true });
    }
  }
  const claimedAt = Date.now();
  const claimed = validateReport(await fetcher(origin, '/claim', token, {}));
  if (!claimed) return { claimed: false };
  const saved = await saveInbox(claimed, inbox);
  const receipt = saved.replace(/\.json$/, '.review.json');
  const prior = await readFile(receipt, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  const resolveClaim = async ({ status, release }) => {
    await fetcher(origin, '/resolve', token, {
      id: claimed.id,
      lease: claimed.lease,
      status,
      ...(release ? { release } : {}),
    });
    // Distinguish the durable decision from the relay's acknowledgement.
    // An acknowledgement does not imply the device has polled yet.
    await recordDelivery(inbox, claimed.id, status, release);
  };
  const persist = async (decision) => {
    await writeFile(receipt + '.tmp', JSON.stringify(decision), { mode: 0o600 });
    await rename(receipt + '.tmp', receipt);
  };
  if (prior) {
    const { status, release } = JSON.parse(prior);
    await resolveClaim({ status, release });
    return { claimed: true, id: claimed.id, status, recovered: true };
  }
  if (env.QA_BUDDY_SUPPORT_CODEX === '1') {
    const { reviewIssue } = await import('./codex-review.mjs');
    const result = await reviewIssue({ report: claimed, inbox, env }, services);
    if (result.deferred) {
      await keepManualLease({ report: claimed, inbox, origin, claimedAt });
      return {
        claimed: true,
        id: claimed.id,
        deferred: true,
        ...(Number.isInteger(result.attempts)
          ? { attempts: result.attempts, attention: result.attempts >= 10, reason: result.reason }
          : { reason: 'Matching review active.' }),
      };
    }
    await persist(result);
    const { status, release } = result;
    await resolveClaim({ status, release });
    return { claimed: true, id: claimed.id, status };
  }
  let review = safeReview(claimed);
  // A proposal is saved beside the report for a human. It never enables a
  // repair, Git operation, release, or notification by itself.
  const proposal =
    review.status === 'needs-review' ? await localProposal(claimed, env).catch(() => null) : null;
  if (proposal)
    await writeFile(saved.replace(/\.json$/, '.proposal.json'), JSON.stringify(proposal) + '\n', {
      mode: 0o600,
      flag: 'wx',
    }).catch((e) => {
      if (e.code !== 'EEXIST') throw e;
    });
  let release;
  if (env.QA_BUDDY_SUPPORT_AUTOFIX === '1' && env.QA_BUDDY_SUPPORT_PUBLISH === '1') {
    const candidates = [dashboard, 'README.md', 'docs/beta.md', 'apps/dashboard/guide.html'];
    const files = new Map();
    try {
      if (
        (await shell('git', ['remote', 'get-url', 'origin'], process.cwd())) !==
        'https://github.com/Trestivo-Learning-Systems/qa-buddy.git'
      )
        throw problem('Untrusted repository.');
      await shell('git', ['fetch', 'origin', 'main'], process.cwd());
      for (const file of candidates)
        files.set(file, await shell('git', ['show', 'origin/main:' + file], process.cwd()));
    } catch {
      files.clear();
    }
    const plan = repairPlan(claimed, files);
    if (plan) {
      try {
        release = await publishRepair(plan);
        review = { status: 'ready', reason: plan.reason };
      } catch {
        review = {
          status: 'needs-review',
          reason: 'Verification or publication incomplete. Inspect GitHub before retrying.',
        };
      }
    }
  }
  await persist({ status: review.status, reason: review.reason, release });
  await resolveClaim({ status: review.status, release });
  return { claimed: true, id: claimed.id, saved, proposal: !!proposal, ...review };
}

export async function main(env = process.env) {
  const result = await processOne(env);
  console.log(JSON.stringify({ time: new Date().toISOString(), ...result }));
  return result;
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href))
  main().catch((error) => {
    console.error('QA Buddy support review unavailable.', error.message);
    process.exitCode = 2;
  });
