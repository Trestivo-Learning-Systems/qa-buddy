import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

export const minimumNode = [22, 13];
export const pidFile = '.qa-buddy-launcher.json';
export const installFile = '.qa-buddy-install.json';
export const maxLauncherRestarts = 2;
export const stopFileFor = (marker) => `.qa-buddy-stop-${marker}`;
export const npmCommand = (platform = process.platform) => (platform === 'win32' ? 'npm.cmd' : 'npm');
export const npxCommand = (platform = process.platform) => (platform === 'win32' ? 'npx.cmd' : 'npx');
export const dashboardHealthUrl = (env = process.env) =>
  `http://127.0.0.1:${env.DASHBOARD_PORT || 4175}/api/health`;
export const nodeIsSupported = (version = process.versions.node) => {
  const [major, minor] = version.split('.').map(Number);
  return major > minimumNode[0] || (major === minimumNode[0] && minor >= minimumNode[1]);
};

export function loadLocalEnv(path = '.env') {
  if (existsSync(path)) process.loadEnvFile(path);
  return existsSync(path);
}

export function setupPlan(env = process.env) {
  const npm = npmCommand();
  return [
    [npm, ['ci']],
    [process.execPath, ['scripts/init-local.mjs']],
    ...(env.DATABASE_URL ? [] : [['docker', ['compose', 'up', '-d', '--wait', 'postgres']]]),
    [npxCommand(), ['playwright', 'install', 'chromium']],
  ];
}

export function localReadiness(env = process.env) {
  return {
    node: nodeIsSupported(),
    modules: ['pg', '@playwright/test', 'pdfjs-dist', 'csv-parse', '@zip.js/zip.js'].every((name) =>
      existsSync('node_modules/' + name + '/package.json'),
    ),
    settings: existsSync('.env'),
    externalDatabase: Boolean(env.DATABASE_URL),
  };
}

export function lockfileHash(path = 'package-lock.json') {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

export function readInstallState(path = installFile) {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    return typeof state.lockfile === 'string' && typeof state.node === 'string' ? state : null;
  } catch {
    return null;
  }
}

export function dependenciesNeedInstall({
  lockfile = lockfileHash(),
  state = readInstallState(),
  ready = localReadiness(),
} = {}) {
  return (
    !ready.modules ||
    !lockfile ||
    !state ||
    state.lockfile !== lockfile ||
    state.node !== process.versions.node
  );
}

export function writeInstallState(path = installFile, lockfile = lockfileHash()) {
  if (!lockfile) throw Error('package-lock.json is required for a reproducible local install.');
  writeFileSync(
    path,
    JSON.stringify({ lockfile, node: process.versions.node, installedAt: new Date().toISOString() }),
    {
      mode: 0o600,
    },
  );
}

export function readLaunchRecord(path = pidFile) {
  try {
    const record = JSON.parse(readFileSync(path, 'utf8'));
    return Number.isInteger(record.pid) &&
      record.pid > 0 &&
      /^qa-buddy-[a-zA-Z0-9-]+$/.test(record.marker) &&
      (!record.stopFile || record.stopFile === stopFileFor(record.marker))
      ? record
      : null;
  } catch {
    return null;
  }
}

export function writeLaunchRecord(record, path = pidFile) {
  writeFileSync(path, JSON.stringify(record), { mode: 0o600 });
}

// `wx` makes two double-clicks deterministic: the second launcher never replaces
// the first launcher's ownership marker.
export function createLaunchRecord(record, path = pidFile) {
  try {
    writeFileSync(path, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

export function removeLaunchRecord(path = pidFile, marker) {
  try {
    if (marker && readLaunchRecord(path)?.marker !== marker) return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
    const child = spawn(command, args, { stdio: 'inherit', env: process.env, shell, ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) =>
      code === 0 ? resolve() : reject(Error(`${command} ${args.join(' ')} stopped (${signal || code}).`)),
    );
  });
}

export async function confirmSetup(input = process.stdin, output = process.stdout) {
  const prompt = createInterface({ input, output, terminal: Boolean(output.isTTY) });
  try {
    return /^(y|yes)$/i.test(
      (await prompt.question('Install local QA Buddy dependencies and browser now? [y/N] ')).trim(),
    );
  } finally {
    prompt.close();
  }
}

export async function waitForDashboard(url = dashboardHealthUrl(), tries = 40, stopped = () => false) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (stopped())
      throw Error('A service failed to start. Check the database and local ports in the launcher output.');
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).ok === true) return new URL(url).origin;
    } catch {
      // The launcher owns the services. A short retry gives PostgreSQL and the API time to start.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw Error('QA Buddy did not become ready. Review the console output and run Start QA Buddy again.');
}

export function restartDelay(attempt) {
  // Short bounded backoff protects an unattended machine from a crash loop.
  return Math.min(1000 * 2 ** Math.max(0, attempt), 4000);
}

export const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function launcherDiagnostics({ record, state = localReadiness(), lockfile = lockfileHash() } = {}) {
  return {
    node: process.versions.node,
    dashboard: dashboardHealthUrl(),
    lockfile: lockfile ? lockfile.slice(0, 12) : null,
    modules: state.modules,
    settings: state.settings,
    externalDatabase: state.externalDatabase,
    pid: record?.pid ?? null,
    restart: record?.restarts ?? 0,
  };
}

export function openBrowser(url, platform = process.platform) {
  if (process.env.QA_BUDDY_NO_OPEN === '1') return;
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => console.warn('Open QA Buddy manually at ' + url));
  child.unref();
}
