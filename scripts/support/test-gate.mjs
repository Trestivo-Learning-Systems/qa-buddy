// Run a Codex-produced candidate in a disposable Linux container.  Dependencies
// come from the trusted base revision.  Candidate source is copied only after
// the container has started without network access.
import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const imagePrefix = 'qa-buddy-support-gate';
const testFile = (file) =>
  /(^|\/)[^/]+(?:\.test|\.spec)\.[cm]?[jt]sx?$/.test(file) ||
  /^scripts\/support-integration\.mjs$/.test(file);
const functional = (file) => /^(apps|packages|scripts|infra)\//.test(file) && !testFile(file);

function fail(message) {
  throw Object.assign(Error(message), { supportGate: true });
}

async function command(commandName, args, options = {}) {
  const { stdout, stderr } = await execFile(commandName, args, {
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  return {
    stdout: Buffer.isBuffer(stdout) ? stdout : stdout.trim(),
    stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8').trim() : stderr.trim(),
  };
}

function timeLeft(deadline) {
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now())
    fail('Candidate verification deadline expired.');
  return deadline - Date.now();
}

async function git(cwd, args) {
  const value = (await command('git', args, { cwd })).stdout;
  return Buffer.isBuffer(value) ? value.toString('utf8').trim() : value;
}

async function changedFiles(cwd, base) {
  const tracked = await git(cwd, ['diff', '--name-only', '--diff-filter=ACMRD', base, '--']);
  const untracked = await git(cwd, ['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean))].sort();
}

export function checkCoverage(files) {
  const production = files.filter(functional);
  if (production.length && !files.some(testFile))
    fail('A functional candidate must include a regression test or support integration test.');
  return { production, tests: files.filter(testFile) };
}

// Only return source locations. Raw test output can contain customer data.
export function failedTests(error) {
  if (error.code !== 1 || error.killed || typeof error.stdout !== 'string') return [];
  const paths = new Set();
  for (const line of error.stdout.split(/^not ok \d+ /m).slice(1)) {
    const match = line.match(/^\s*location: ['"]?(?:file:\/\/)?\/work\/app\/([\w./-]+\.test\.mjs:\d+:\d+)/m);
    if (match && !match[1].includes('..')) paths.add(match[1]);
    if (paths.size === 8) break;
  }
  return [...paths];
}

// The gate only uses /trusted/node_modules. A new QA Buddy build number
// must not create a new Chromium image when every dependency is unchanged.
// The actual candidate still has its original manifests and build number.
export function dependencyManifest(source) {
  const manifest = JSON.parse(source);
  manifest.version = '0.0.0';
  if (manifest.packages?.['']) manifest.packages[''].version = '0.0.0';
  return JSON.stringify(manifest);
}

async function makeImage({ cwd, base, temp, deadline, run = command }) {
  const hash = createHash('sha256');
  for (const name of ['package.json', 'package-lock.json']) {
    const { stdout } = await command('git', ['show', base + ':' + name], { cwd, encoding: 'buffer' });
    const dependencies = dependencyManifest(stdout);
    await writeFile(join(temp, name), dependencies, { mode: 0o600 });
    hash.update(dependencies);
  }
  const dockerfile = `FROM node:22.23.2-bookworm-slim\nRUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*\nCOPY package.json package-lock.json /trusted/\nRUN cd /trusted && npm ci --ignore-scripts && npx playwright install --with-deps chromium && mkdir -p /ms-playwright && cp -a /root/.cache/ms-playwright/. /ms-playwright/ && chown -R node:node /trusted /ms-playwright\nUSER node\nWORKDIR /work\n`;
  const image = imagePrefix + ':' + hash.update(dockerfile).digest('hex').slice(0, 20);
  await writeFile(join(temp, 'Dockerfile'), dockerfile, { mode: 0o600 });
  try {
    await run('docker', ['image', 'inspect', image], { timeout: Math.min(timeLeft(deadline), 15000) });
  } catch {
    await run('docker', ['build', '--pull=false', '--network=default', '-t', image, temp], {
      timeout: timeLeft(deadline),
    });
  }
  return image;
}

/**
 * Verify an unstaged Codex candidate at `cwd`.  The container is unprivileged,
 * has no network, no host credentials, no writable host mounts, and starts
 * from dependencies installed from `base` before the candidate is copied in.
 */
export async function verifyCandidate({ cwd, base, deadline, run = command }) {
  cwd = resolve(cwd);
  if (!/^[a-f0-9]{40}$/i.test(base || '')) fail('Use an exact base commit SHA.');
  if ((await git(cwd, ['rev-parse', 'HEAD'])) !== base) fail('Candidate HEAD must equal its declared base.');
  if (
    await git(cwd, ['diff', '--cached', '--quiet'])
      .then(() => false)
      .catch(() => true)
  )
    fail('Candidate must not contain staged changes.');
  const files = await changedFiles(cwd, base);
  if (!files.length) fail('Candidate has no changes.');
  if (files.some(functional) && !files.some(testFile))
    return { ok: false, failures: ['Functional change requires a regression test.'] };
  const coverage = checkCoverage(files);
  const root = await mkdtemp(join(tmpdir(), 'qa-buddy-candidate-gate-'));
  try {
    const image = await makeImage({ cwd, base, temp: root, deadline, run });
    const shell = [
      'set -eu',
      'cp -a /candidate /work/app',
      'cd /work/app',
      'ln -s /trusted/node_modules node_modules',
      'export PLAYWRIGHT_BROWSERS_PATH=/ms-playwright',
      // Do not let a candidate redefine an npm script.  These command forms are
      // fixed by this gate and are evaluated only inside the networkless container.
      'node --test apps/runner/*.test.mjs apps/api/*.test.mjs apps/dashboard/*.test.mjs packages/ai-gateway/*.test.mjs scripts/*.test.mjs apps/central/*.test.mjs',
      'node scripts/support-integration.mjs',
    ].join('\n');
    const result = await run(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--pids-limit',
        '512',
        '--memory',
        '3g',
        '--cpus',
        '2',
        '--tmpfs',
        '/tmp:rw,exec,nosuid,nodev,size=1g,uid=1000,gid=1000,mode=700',
        '--tmpfs',
        '/work:rw,nosuid,nodev,size=3g,uid=1000,gid=1000,mode=700',
        '--mount',
        `type=bind,src=${cwd},dst=/candidate,readonly`,
        image,
        'sh',
        '-ceu',
        shell,
      ],
      { timeout: timeLeft(deadline) },
    ).catch((error) => {
      const failures = failedTests(error);
      if (!failures.length) throw error;
      return { failures };
    });
    if (result?.failures) return { ok: false, failures: result.failures };
    return { ok: true, image, files, coverage };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
