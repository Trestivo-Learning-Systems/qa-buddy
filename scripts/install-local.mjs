import { setupChecks, validStateKey } from '../apps/api/setup-wizard.mjs';
import { execFileSync } from 'node:child_process';
import {
  confirmSetup,
  loadLocalEnv,
  localReadiness,
  nodeIsSupported,
  run,
  setupPlan,
  writeInstallState,
} from './local-launcher.mjs';

loadLocalEnv();
const check = () => ({
  ...localReadiness(),
  compose:
    Boolean(process.env.DATABASE_URL) ||
    (() => {
      try {
        execFileSync('docker', ['compose', 'version'], { stdio: 'ignore', timeout: 5000 });
        execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 5000 });
        return true;
      } catch {
        return false;
      }
    })(),
});
const state = check();
if (process.argv.includes('--check')) {
  // A CLI check can run before the API starts. Do not start services or create application tables.
  let client;
  try {
    const { default: pg } = await import('pg');
    client = new pg.Client({
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
      ...(state.externalDatabase
        ? { connectionString: process.env.DATABASE_URL }
        : {
            host: '127.0.0.1',
            port: 55475,
            user: 'pack',
            database: 'pack',
            password: process.env.PACK_DB_PASSWORD,
          }),
    });
    await client.connect();
    state.database = Boolean((await client.query('SELECT 1')).rowCount);
  } catch {
    state.database = false;
  } finally {
    await client?.end().catch(() => {});
  }
  state.encryption = validStateKey(process.env.PACK_AUTH_STATE_KEY);
  state.storage = await setupChecks.data();
  state.chromium = await setupChecks.browser();
  const missing = Object.entries(state)
    .filter(([id, ok]) => !ok && id !== 'externalDatabase')
    .map(([id]) => id);
  console.log(JSON.stringify({ ready: !missing.length, ...state, missing }, null, 2));
  process.exit(missing.length ? 1 : 0);
}
if (!nodeIsSupported()) throw Error('Install Node.js 22.13 or newer, then run this launcher again.');
if (!state.compose)
  throw Error('Install and start Docker Desktop or configure DATABASE_URL before local setup.');
if (!process.argv.includes('--yes') && !(await confirmSetup())) {
  console.log('Setup cancelled. Nothing changed.');
  // Distinguish a deliberate cancellation from a completed install so the
  // double-click launcher cannot continue into initialization or Compose.
  process.exit(2);
}
for (const [command, args] of setupPlan()) await run(command, args);
// This is deliberately written last: an interrupted browser download or migration
// will be repaired on the next launcher run instead of being treated as installed.
writeInstallState();
console.log('Local setup is ready. Run the launcher again to start QA Buddy.');
