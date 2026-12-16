// Only for a disposable installation. The Studio test creates demo history.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
assert(
  process.env.GITHUB_ACTIONS === 'true' || process.env.QA_BUDDY_DISPOSABLE === '1',
  'Use a disposable installation.',
);
const env = {
  ...process.env,
  PACK_TEST_DATABASE_URL:
    process.env.DATABASE_URL ||
    'postgresql://pack:' + encodeURIComponent(process.env.PACK_DB_PASSWORD) + '@127.0.0.1:55475/pack',
};
for (const script of ['test:all', 'test:studio', 'test:beta']) {
  const task = spawnSync('npm', ['run', script], { env, stdio: 'inherit' });
  if (task.status !== 0) process.exit(task.status || 1);
}

const learning = spawnSync(process.execPath, ['scripts/learning-check.mjs'], {
  env: { ...env, QA_BUDDY_DISPOSABLE: '1' },
  stdio: 'inherit',
});
if (learning.status !== 0) process.exit(learning.status || 1);
