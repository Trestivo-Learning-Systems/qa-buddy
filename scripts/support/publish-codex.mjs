// Publish an already-tested Codex working diff. The caller owns diagnosis and tests.
// This module only accepts a clean, pinned QA Buddy checkout and a narrow file allowlist.
import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const official = 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git';
const issuePattern = /^[a-f0-9-]{36}$/i;
const betaPattern = /^0\.2\.0-beta\.(\d+)$/;
const forbidden =
  /(?:^|\/)(?:\.env(?:\.|$)|node_modules|artifacts|data|auth-state|credentials|\.ssh)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i;

function fail(message) {
  return Object.assign(Error(message), { support: true });
}

function safeEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('QA_BUDDY_')));
}

async function shell(command, args, cwd, deadline = Date.now() + 45 * 60_000) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) throw fail('The issue lease deadline elapsed before publication completed.');
  const result = await execFile(command, args, {
    cwd,
    env: {
      ...safeEnv(),
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.version',
      GIT_CONFIG_VALUE_0: 'HTTP/1.1',
    },
    timeout,
    killSignal: 'SIGTERM',
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout.trim();
}

const lines = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const unique = (values) => [...new Set(values)];

function allowed(path, allowlist) {
  return allowlist.includes(path);
}

function validatePaths(paths, allowlist) {
  if (!paths.length) throw fail('Codex did not produce a source change.');
  for (const path of paths) {
    if (forbidden.test(path) || !allowed(path, allowlist))
      throw fail('Change outside the approved issue scope: ' + path);
  }
}

async function existingRelease(run, cwd, issueId) {
  const log = await run('git', ['log', '--format=%H%x00%B%x00', 'origin/main'], cwd);
  const entries = log.split('\0');
  for (let index = 0; index + 1 < entries.length; index += 2) {
    const [commit, message] = [entries[index].trim(), entries[index + 1].trim()];
    if (!message.includes('QA-Buddy-Issue: ' + issueId)) continue;
    const packageJson = JSON.parse(await run('git', ['show', commit + ':package.json'], cwd));
    if (!betaPattern.test(packageJson.version || '')) continue;
    const tag = 'v' + packageJson.version;
    try {
      const release = JSON.parse(
        await run('gh', ['release', 'view', tag, '--json', 'url,isDraft,assets'], cwd),
      );
      const archive = 'qa-buddy-' + commit + '.zip';
      if (
        !release.isDraft &&
        release.url === 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/' + tag &&
        release.assets?.some(
          (asset) => asset.name === archive && /^sha256:[a-f0-9]{64}$/.test(asset.digest || ''),
        )
      )
        if ((await run('git', ['ls-remote', 'origin', 'refs/tags/' + tag], cwd)).split(/\s/)[0] === commit)
          return { version: packageJson.version, url: release.url, commit };
    } catch {
      // A prior commit without a usable release remains a candidate for a fresh repair.
    }
  }
}

export async function waitForChecks(run, cwd, commit, deadline, sleep, paths) {
  const required = new Set(['Beta checks', 'Release safety']);
  if (
    paths.some((path) =>
      /^(?:infra\/windows\/agent\/|tests\/windows\/|apps\/runner\/|apps\/api\/(?:navigation|sessions|project-learning)\.mjs$)/.test(
        path,
      ),
    )
  )
    required.add('Windows navigation');
  while (Date.now() < deadline) {
    const records = JSON.parse(
      await run('gh', ['run', 'list', '--commit', commit, '--json', 'name,status,conclusion'], cwd),
    );
    const matching = records.filter((record) => required.has(record.name));
    if (matching.some((record) => record.conclusion && record.conclusion !== 'success'))
      throw fail('GitHub verification failed for ' + commit + '.');
    if (
      new Set(matching.map((record) => record.name)).size === required.size &&
      matching.every((record) => record.status === 'completed' && record.conclusion === 'success')
    )
      return;
    await sleep(15_000);
  }
  throw fail('GitHub verification did not finish before the issue lease deadline.');
}

/**
 * Publishes a Codex-produced diff after the caller has run its isolated tests.
 * `allowedPaths` must name every source path Codex was allowed to edit.
 */
export async function publishCandidate({
  cwd = process.cwd(),
  base,
  issueId,
  allowedPaths,
  deadline = Date.now() + 45 * 60_000,
  run = shell,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  if (!/^[a-f0-9]{40}$/i.test(base || '') || !issuePattern.test(issueId || ''))
    throw fail('A pinned base commit and issue UUID are required.');
  if (
    !Array.isArray(allowedPaths) ||
    !allowedPaths.length ||
    allowedPaths.some((path) => typeof path !== 'string' || !path)
  )
    throw fail('An explicit source allowlist is required.');
  if (!Number.isFinite(deadline) || deadline <= Date.now())
    throw fail('The issue lease deadline elapsed before publication started.');
  const call = (command, args, path) => run(command, args, path, deadline);
  const root = resolve(await call('git', ['rev-parse', '--show-toplevel'], cwd));
  if ((await call('git', ['symbolic-ref', '--short', 'HEAD'], root)) !== 'main')
    throw fail('Codex must work on main.');
  if ((await call('git', ['rev-parse', 'HEAD'], root)) !== base)
    throw fail('Codex base changed before publication.');
  for (const args of [
    ['remote', 'get-url', 'origin'],
    ['remote', 'get-url', '--push', 'origin'],
  ])
    if ((await call('git', args, root)) !== official) throw fail('The trusted QA Buddy remote is required.');
  if ((await call('git', ['diff', '--cached', '--name-only'], root)).trim())
    throw fail('Codex may not stage changes.');
  const status = lines(await call('git', ['status', '--porcelain'], root));
  if (status.some((line) => ![' M', 'M ', ' D', 'D ', '??'].includes(line.slice(0, 2))))
    throw fail('The Codex checkout contains untracked, renamed, or conflicting files.');
  const changed = unique([
    ...lines(await call('git', ['diff', '--name-only', base], root)),
    ...lines(await call('git', ['ls-files', '--others', '--exclude-standard'], root)),
  ]);
  validatePaths(changed, allowedPaths);
  const recovered = await existingRelease(call, root, issueId);
  if (recovered) return { ...recovered, recovered: true };

  const packagePath = join(root, 'package.json');
  const lockPath = join(root, 'package-lock.json');
  const packageJson = JSON.parse(await readFile(packagePath, 'utf8'));
  const match = betaPattern.exec(packageJson.version || '');
  if (!match) throw fail('Publication requires a beta version.');
  const version = '0.2.0-beta.' + (Number(match[1]) + 1);
  const lockJson = JSON.parse(await readFile(lockPath, 'utf8'));
  packageJson.version = version;
  lockJson.version = version;
  if (lockJson.packages?.['']) lockJson.packages[''].version = version;
  await writeFile(packagePath, JSON.stringify(packageJson, null, 2) + '\n');
  await writeFile(lockPath, JSON.stringify(lockJson, null, 2) + '\n');

  const trusted = await call('git', ['show', base + ':scripts/check-release.mjs'], root);
  const checkDir = await mkdtemp(join(tmpdir(), 'qa-buddy-trusted-release-'));
  const checkPath = join(checkDir, 'check-release.mjs');
  await writeFile(checkPath, trusted, { mode: 0o700 });
  try {
    await call('git', ['add', '--', ...changed, 'package.json', 'package-lock.json'], root);
    const staged = unique(lines(await call('git', ['diff', '--cached', '--name-only'], root)));
    validatePaths(
      staged.filter((path) => !['package.json', 'package-lock.json'].includes(path)),
      allowedPaths,
    );
    await call(
      'git',
      [
        '-c',
        'user.name=QA Buddy Codex',
        '-c',
        'user.email=qa-buddy-codex@users.noreply.github.com',
        'commit',
        '-m',
        'Resolve QA Buddy issue ' + issueId,
        '-m',
        'QA-Buddy-Issue: ' + issueId,
      ],
      root,
    );
    const commit = await call('git', ['rev-parse', 'HEAD'], root);
    await call('node', [checkPath], root);
    await call('git', ['push', 'origin', 'HEAD:main'], root);
    if ((await call('git', ['ls-remote', 'origin', 'refs/heads/main'], root)).split(/\s/)[0] !== commit)
      throw fail('The pushed main revision could not be confirmed.');
    await waitForChecks(call, root, commit, deadline, sleep, changed);
    const archive = join('artifacts', 'qa-buddy-' + commit + '.zip');
    const archiveBytes = await readFile(join(root, archive));
    const digest = createHash('sha256').update(archiveBytes).digest('hex');
    const checksum = archive + '.sha256';
    await writeFile(join(root, checksum), digest + '\n');
    const tag = 'v' + version;
    await call(
      'gh',
      [
        'release',
        'create',
        tag,
        '--target',
        commit,
        '--prerelease',
        '--notes',
        'Verified QA Buddy pilot build. Download the source archive and install manually.',
        '--title',
        'QA Buddy ' + version,
        archive,
        checksum,
      ],
      root,
    );
    const release = JSON.parse(
      await call('gh', ['release', 'view', tag, '--json', 'url,isDraft,assets'], root),
    );
    if (
      release.isDraft ||
      release.url !== 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/' + tag ||
      !release.assets?.some(
        (asset) => asset.name === basename(archive) && asset.digest === 'sha256:' + digest,
      )
    )
      throw fail('The published source archive did not verify.');
    if ((await call('git', ['ls-remote', 'origin', 'refs/tags/' + tag], root)).split(/\s/)[0] !== commit)
      throw fail('The release tag does not point to the published revision.');
    return { version, url: release.url, commit };
  } finally {
    await rm(checkDir, { recursive: true, force: true });
  }
}
