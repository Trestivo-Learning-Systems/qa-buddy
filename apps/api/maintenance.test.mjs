import test from 'node:test';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMaintenance } from './maintenance.mjs';

function fakePool({ active = false } = {}) {
  const rows = { runs: [{ id: 'run-1', project: 'demo' }], campaigns: [] };
  return {
    rows,
    async query(sql, values = []) {
      if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
      if (
        sql.startsWith('SET TRANSACTION') ||
        sql.startsWith('SELECT pg_advisory_xact_lock') ||
        sql.startsWith('LOCK TABLE')
      )
        return { rows: [] };
      if (sql.includes('to_regclass'))
        return {
          rows: [
            {
              table:
                /learning_journals|test_library|campaigns|runs|tests|attempts|artifacts|visual_baselines/.test(
                  values[0],
                )
                  ? values[0]
                  : null,
            },
          ],
        };
      if (sql.includes("state->>'status'")) return { rows: active ? [{ '?column?': 1 }] : [] };
      const count = sql.match(/COUNT\(\*\).*FROM "(\w+)"/);
      if (count) return { rows: [{ n: rows[count[1]]?.length || 0 }] };
      const select = sql.match(/^SELECT \* FROM "(\w+)"/);
      if (select) return { rows: rows[select[1]] || [] };
      if (sql.startsWith('TRUNCATE')) {
        rows.runs = [];
        rows.campaigns = [];
        return { rows: [] };
      }
      if (sql.startsWith('DELETE FROM')) {
        const match = sql.match(/"(\w+)"/);
        rows[match[1]] = [];
        return { rows: [] };
      }
      if (sql.startsWith('SELECT pg_get_serial_sequence')) return { rows: [{ sequence: null }] };
      const insert = sql.match(/^INSERT INTO "(\w+)"/);
      if (insert) {
        rows[insert[1]] = JSON.parse(values[0]);
        return { rows: [] };
      }
      throw Error('Unexpected query ' + sql);
    },
  };
}
test('signed backups round-trip and reject changed data or weak confirmation', async () => {
  const pool = fakePool();
  const env = { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') };
  const service = createMaintenance({
    pool,
    env,
    root: process.cwd(),
    transaction: async (work) => work(pool),
  });
  const backup = await service.backup();
  const legacy = {
    ...backup,
    signature: createHmac('sha256', env.PACK_AUTH_STATE_KEY)
      .update(
        JSON.stringify({
          format: backup.format,
          createdAt: backup.createdAt,
          nonce: backup.nonce,
          tables: backup.tables,
          privateConfig: null,
        }),
      )
      .digest('hex'),
  };
  assert.equal(service.inspect(legacy).total, 1, 'pre-evidence standard backup signature remains valid');
  const info = service.inspect(backup);
  assert.equal(info.total, 1);
  assert.equal(info.tables.runs, 1);
  await assert.rejects(service.restore(backup, 'RESTORE nope'), /confirmation/);
  await service.restore(backup, 'RESTORE ' + info.token);
  assert.deepEqual(pool.rows.runs, [{ id: 'run-1', project: 'demo' }]);
  backup.tables.runs[0].id = 'changed';
  assert.throws(() => service.inspect(backup), /signature/);
});
test('diagnostics never expose configuration values', async () => {
  const env = {
    PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex'),
    DATABASE_URL: 'postgres://private',
    PACK_CALLBACK_TOKEN: 'secret',
  };
  const service = createMaintenance({
    pool: fakePool(),
    env,
    root: process.cwd(),
    transaction: async (work) => work(fakePool()),
  });
  const diagnostic = await service.diagnostic();
  assert.equal(diagnostic.options.DATABASE_URL, true);
  assert(!JSON.stringify(diagnostic).includes('postgres://private'));
});
test('backup is refused while a campaign is testing or reporting', async () => {
  const service = createMaintenance({
    pool: fakePool({ active: true }),
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root: process.cwd(),
    transaction: async (work) => work(fakePool({ active: true })),
  });
  await assert.rejects(service.backup(), /Stop active campaigns/);
});
test('private configuration is encrypted and restored into a fresh recovery folder', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-maintenance-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.env'), 'PACK_SECRET=private\n');
  const pool = fakePool();
  const service = createMaintenance({
    pool,
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root,
    transaction: async (work) => work(pool),
  });
  const snapshot = await service.backup({
    includePrivateConfig: true,
    recoveryPassphrase: 'a long recovery passphrase',
  });
  assert(!JSON.stringify(snapshot).includes('PACK_SECRET'));
  const info = service.inspect(snapshot, { recoveryPassphrase: 'a long recovery passphrase' });
  await assert.rejects(
    service.restore(snapshot, 'RESTORE ' + info.token + ' CONFIG', {
      restorePrivateConfig: true,
      recoveryPassphrase: 'wrong passphrase value',
    }),
    /passphrase/,
  );
  const result = await service.restore(snapshot, 'RESTORE ' + info.token + ' CONFIG', {
    restorePrivateConfig: true,
    recoveryPassphrase: 'a long recovery passphrase',
  });
  assert.equal(await readFile(join(result.recoveredConfig, '.env'), 'utf8'), 'PACK_SECRET=private\n');
});
test('a transfer backup can be authenticated on a fresh installation with a different state key', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-transfer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = createMaintenance({
    pool: fakePool(),
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root,
    transaction: async (work) => work(fakePool()),
  });
  const snapshot = await source.backup({
    includePrivateConfig: true,
    recoveryPassphrase: 'a long transfer recovery passphrase',
  });
  assert(!JSON.stringify(snapshot).includes('run-1'));
  const targetPool = fakePool();
  const target = createMaintenance({
    pool: targetPool,
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root,
    transaction: async (work) => work(targetPool),
  });
  const info = target.inspect(snapshot, { recoveryPassphrase: 'a long transfer recovery passphrase' });
  assert.equal(info.transferred, true);
  await target.restore(snapshot, 'RESTORE ' + info.token, {
    recoveryPassphrase: 'a long transfer recovery passphrase',
  });
  await assert.rejects(
    Promise.resolve().then(() =>
      target.inspect(snapshot, { recoveryPassphrase: 'wrong recovery passphrase' }),
    ),
    /passphrase/,
  );
  const ordinary = await source.backup();
  assert.throws(() => target.inspect(ordinary), /signature/);
});
test('encrypted evidence installs only safe absent files and repairs visual baseline paths', async (t) => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'qa-evidence-source-'));
  const targetRoot = await mkdtemp(join(tmpdir(), 'qa-evidence-target-'));
  t.after(() =>
    Promise.all([
      rm(sourceRoot, { recursive: true, force: true }),
      rm(targetRoot, { recursive: true, force: true }),
    ]),
  );
  const shot = '11111111-1111-4111-8111-111111111111.png';
  const baseline = join(sourceRoot, 'data', 'visuals', 'baselines', 'scope', 'baseline.png');
  await mkdir(join(sourceRoot, 'data', 'evidence'), { recursive: true });
  await mkdir(join(baseline, '..'), { recursive: true });
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  await writeFile(join(sourceRoot, 'data', 'evidence', shot), png);
  await writeFile(baseline, png);
  const sourcePool = fakePool();
  sourcePool.rows.artifacts = [{ id: 1, run_id: 'run-1', name: 'shot', path: '/api/evidence/' + shot }];
  sourcePool.rows.visual_baselines = [
    {
      scope: 'scope',
      case_id: 'case',
      sha256: createHash('sha256').update(png).digest('hex'),
      path: baseline,
    },
  ];
  const source = createMaintenance({
    pool: sourcePool,
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root: sourceRoot,
    transaction: async (work) => work(sourcePool),
  });
  await assert.rejects(source.backup({ includeEvidence: true }), /requires an encrypted backup/);
  const snapshot = await source.backup({
    includePrivateConfig: true,
    includeEvidence: true,
    recoveryPassphrase: 'evidence recovery passphrase',
  });
  assert(!JSON.stringify(snapshot).includes('screenshot'));
  const failedRoot = await mkdtemp(join(tmpdir(), 'qa-evidence-failed-'));
  t.after(() => rm(failedRoot, { recursive: true, force: true }));
  const failed = createMaintenance({
    pool: fakePool(),
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root: failedRoot,
    transaction: async () => {
      throw Error('database rollback');
    },
  });
  const failedInfo = failed.inspect(snapshot, { recoveryPassphrase: 'evidence recovery passphrase' });
  await assert.rejects(
    failed.restore(snapshot, 'RESTORE ' + failedInfo.token + ' EVIDENCE', {
      restoreEvidence: true,
      recoveryPassphrase: 'evidence recovery passphrase',
    }),
    /database rollback/,
  );
  await assert.rejects(readFile(join(failedRoot, 'data', 'evidence', shot)), /ENOENT/);
  const targetPool = fakePool();
  const target = createMaintenance({
    pool: targetPool,
    env: { PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex') },
    root: targetRoot,
    transaction: async (work) => work(targetPool),
  });
  const info = target.inspect(snapshot, { recoveryPassphrase: 'evidence recovery passphrase' });
  assert.equal(info.evidenceFiles, 2);
  await mkdir(join(targetRoot, 'data', 'evidence'), { recursive: true });
  const conflict = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  await writeFile(join(targetRoot, 'data', 'evidence', shot), conflict);
  await assert.rejects(
    target.restore(snapshot, 'RESTORE ' + info.token + ' EVIDENCE', {
      restoreEvidence: true,
      recoveryPassphrase: 'evidence recovery passphrase',
    }),
    /conflicts/,
  );
  assert.deepEqual(await readFile(join(targetRoot, 'data', 'evidence', shot)), conflict);
  await rm(join(targetRoot, 'data', 'evidence', shot));
  const result = await target.restore(snapshot, 'RESTORE ' + info.token + ' EVIDENCE', {
    restoreEvidence: true,
    recoveryPassphrase: 'evidence recovery passphrase',
  });
  assert.equal(result.restoredEvidence, 2);
  assert.deepEqual(await readFile(join(targetRoot, 'data', 'evidence', shot)), png);
  assert.deepEqual(
    await readFile(join(targetRoot, 'data', 'visuals', 'baselines', 'scope', 'baseline.png')),
    png,
  );
  assert.equal(
    targetPool.rows.visual_baselines[0].path,
    join(targetRoot, 'data', 'visuals', 'baselines', 'scope', 'baseline.png'),
  );
});
