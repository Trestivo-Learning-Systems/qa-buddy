import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import {
  minimumNode,
  nodeIsSupported,
  npmCommand,
  npxCommand,
  dashboardHealthUrl,
  createLaunchRecord,
  dependenciesNeedInstall,
  lockfileHash,
  maxLauncherRestarts,
  readLaunchRecord,
  readInstallState,
  removeLaunchRecord,
  restartDelay,
  setupPlan,
  writeInstallState,
  writeLaunchRecord,
} from './local-launcher.mjs';

test('launcher requires Node 22.13 and chooses the correct npm command', () => {
  assert.deepEqual(minimumNode, [22, 13]);
  assert.equal(nodeIsSupported('22.12.9'), false);
  assert.equal(nodeIsSupported('22.13.0'), true);
  assert.equal(nodeIsSupported('23.0.0'), true);
  assert.equal(npmCommand('win32'), 'npm.cmd');
  assert.equal(npmCommand('darwin'), 'npm');
  assert.equal(npxCommand('win32'), 'npx.cmd');
  assert.equal(dashboardHealthUrl({ DASHBOARD_PORT: '4999' }), 'http://127.0.0.1:4999/api/health');
});

test('external database setup omits Docker Compose', () => {
  assert(!setupPlan({ DATABASE_URL: 'postgresql://example' }).some(([command]) => command === 'docker'));
  assert(setupPlan({}).some(([command]) => command === 'docker'));
});

test('launcher records are private and only accept the expected shape', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-launcher-test-'));
  const path = join(dir, 'record.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  writeLaunchRecord({ pid: 42, marker: 'qa-buddy-test', startedAt: 'now' }, path);
  assert.deepEqual(readLaunchRecord(path), { pid: 42, marker: 'qa-buddy-test', startedAt: 'now' });
  assert.match(await readFile(path, 'utf8'), /qa-buddy-test/);
  removeLaunchRecord(path);
  assert.equal(readLaunchRecord(path), null);
});

test('a simultaneous launcher cannot replace an existing ownership marker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-launcher-race-'));
  const path = join(dir, 'record.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(createLaunchRecord({ pid: 42, marker: 'qa-buddy-first' }, path), true);
  assert.equal(createLaunchRecord({ pid: 43, marker: 'qa-buddy-second' }, path), false);
  assert.equal(readLaunchRecord(path).marker, 'qa-buddy-first');
});

test('dependency manifest detects lockfile changes and restart backoff is bounded', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-launcher-install-'));
  const lock = join(dir, 'package-lock.json');
  const manifest = join(dir, 'install.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await (await import('node:fs/promises')).writeFile(lock, '{"lockfileVersion":3}');
  const hash = lockfileHash(lock);
  writeInstallState(manifest, hash);
  const state = { modules: true };
  assert.equal(
    dependenciesNeedInstall({ lockfile: hash, state: readInstallState(manifest), ready: state }),
    false,
  );
  assert.equal(
    dependenciesNeedInstall({ lockfile: 'changed', state: readInstallState(manifest), ready: state }),
    true,
  );
  assert.equal(maxLauncherRestarts, 2);
  assert.equal(restartDelay(0), 1000);
  assert.equal(restartDelay(20), 4000);
});

test(
  'isolated supervisor retries a failing child and cleans up its marker',
  { timeout: 15000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-supervisor-'));
    const root = resolve(import.meta.dirname, '..');
    t.after(() => rm(dir, { recursive: true, force: true }));
    await Promise.all([
      symlink(join(root, 'scripts'), join(dir, 'scripts'), 'junction'),
      symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction'),
      writeFile(join(dir, 'package-lock.json'), await readFile(join(root, 'package-lock.json'))),
      writeFile(join(dir, '.env'), 'DATABASE_URL=postgresql://invalid.example/qa\n'),
    ]);
    const hash = lockfileHash(join(dir, 'package-lock.json'));
    writeInstallState(join(dir, '.qa-buddy-install.json'), hash);
    const child = spawn(process.execPath, [join(root, 'scripts/launch-local.mjs')], {
      cwd: dir,
      env: { ...process.env, QA_BUDDY_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const code = await new Promise((resolveExit, reject) => {
      child.once('error', reject);
      child.once('exit', resolveExit);
    });
    assert.notEqual(code, 0);
    assert.match(output, /Restarting QA Buddy services \(1\/2\)/);
    assert.equal(readLaunchRecord(join(dir, '.qa-buddy-launcher.json')), null);
  },
);
