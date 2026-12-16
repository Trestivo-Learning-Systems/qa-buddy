import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const setupChecks = {
  database: async () => {
    try {
      const { db } = await import('./db.mjs');
      await db.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  },
  demo: async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${process.env.APP_PORT || 4173}/`, {
        signal: AbortSignal.timeout(1200),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  },
  browser: async () => {
    let runtime;
    try {
      const { chromium } = await import('playwright');
      if (!existsSync(chromium.executablePath())) return false;
      runtime = await chromium.launch({ headless: true });
      return true;
    } catch {
      return false;
    } finally {
      await runtime?.close();
    }
  },
  data: async () => {
    let folder;
    try {
      const data = resolve('data');
      await mkdir(data, { recursive: true });
      folder = await mkdtemp(join(data, '.qa-buddy-health-'));
      await writeFile(join(folder, 'write-check'), 'ok', { flag: 'wx', mode: 0o600 });
      await access(join(folder, 'write-check'));
      return true;
    } catch {
      return false;
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  },
};

export function validStateKey(value) {
  if (typeof value !== 'string' || !value) return false;
  const bytes = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  return bytes.length === 32;
}

let cached;
export async function setupStatus(deps = setupChecks, { force = false } = {}) {
  if (deps === setupChecks && cached && !force && Date.now() - cached.at < 30000) return cached.value;
  const [database, demo, browser, data] = await Promise.all([
    deps.database(),
    deps.demo(),
    deps.browser(),
    deps.data(),
  ]);
  const settings = Boolean(
    validStateKey(process.env.PACK_AUTH_STATE_KEY) &&
    (process.env.DATABASE_URL || process.env.PACK_DB_PASSWORD),
  );
  const checks = [
    {
      id: 'node',
      label: 'Node.js runtime',
      ok:
        Number(process.versions.node.split('.')[0]) > 22 ||
        (Number(process.versions.node.split('.')[0]) === 22 &&
          Number(process.versions.node.split('.')[1]) >= 13),
      detail: process.version,
      fix: 'Install Node.js 22.13 or newer, then restart QA Buddy.',
    },
    {
      id: 'database',
      label: 'Results database',
      ok: database,
      detail: process.env.DATABASE_URL ? 'External PostgreSQL' : 'Local PostgreSQL',
      fix: 'Start Docker Desktop and run the local launcher, or verify DATABASE_URL.',
    },
    {
      id: 'settings',
      label: 'Private local settings',
      ok: settings,
      detail: 'Database connection and session encryption key',
      fix: 'Run the local launcher to generate private settings.',
    },
    {
      id: 'browser',
      label: 'Chromium browser',
      ok: browser,
      detail: browser ? 'Launched and closed a test browser.' : 'Chromium could not start.',
      fix: 'Install Chromium below and check again.',
    },
    {
      id: 'demo',
      label: 'Demo application',
      ok: demo,
      detail: 'Local coffee-shop application',
      fix: 'Restart QA Buddy from the local launcher.',
    },
    {
      id: 'data',
      label: 'Local evidence storage',
      ok: data,
      detail: data ? 'Writable data directory' : 'Could not write to the data directory',
      fix: 'Give the QA Buddy folder write permission.',
    },
  ];
  const result = {
    ready: checks.every((check) => check.ok),
    checks,
    next: checks.every((check) => check.ok)
      ? 'You can safely open the guided campaign.'
      : 'Use the local launcher to fix the items marked Needs attention, then check again.',
  };
  if (deps === setupChecks) cached = { at: Date.now(), value: result };
  return result;
}

// The launcher handles dependencies and private settings. Re-check current state on demand.
export function setupPrepare() {
  return setupStatus(setupChecks, { force: true });
}
