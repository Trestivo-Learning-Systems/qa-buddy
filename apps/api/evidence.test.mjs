import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { outcomeFor, runFingerprint } from './evidence.mjs';

test('expected failures are recorded separately while timeouts remain unexpected', () => {
  assert.equal(outcomeFor('failed', 'failed'), 'expected_failure');
  assert.equal(outcomeFor('passed', 'failed'), 'unexpected_pass');
  assert.equal(outcomeFor('timedOut', 'failed'), 'unexpected_failure');
  assert.equal(outcomeFor('interrupted', 'failed'), 'unexpected_failure');
});

test('evidence hash is stable and excludes attachment paths and raw stacks', () => {
  const common = {
    project: 'QA',
    startedAt: '2026-12-15T00:00:00.000Z',
    durationMs: 20,
    source: 'reporter',
    metadata: { build: '42', environment: 'staging' },
  };
  const first = runFingerprint({
    ...common,
    rows: [{ testKey: 'case-1', status: 'passed', artifacts: [{ path: '/secret/a' }], errorStack: 'one' }],
  });
  const second = runFingerprint({
    ...common,
    rows: [{ testKey: 'case-1', status: 'passed', artifacts: [{ path: '/secret/b' }], errorStack: 'two' }],
  });
  assert.equal(first, second);
  assert.equal(
    first,
    runFingerprint({
      ...common,
      metadata: { environment: 'staging', build: '42' },
      rows: [{ testKey: 'case-1', status: 'passed' }],
    }),
  );
});

test(
  'normalized evidence is idempotent and rejects changed reuse',
  { skip: !process.env.PACK_TEST_DATABASE_URL },
  async (t) => {
    const admin = new pg.Client({ connectionString: process.env.PACK_TEST_DATABASE_URL });
    await admin.connect();
    const schema = 'evidence_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    t.after(async () => {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    const scoped = new URL(process.env.PACK_TEST_DATABASE_URL);
    scoped.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = scoped.href;
    const { ingestNormalized, getRun } = await import('./ingest.mjs');
    const { db } = await import('./db.mjs');
    t.after(() => db.end());
    const payload = {
      runId: 'evidence-run',
      project: 'Evidence',
      startedAt: '2026-12-15T00:00:00.000Z',
      durationMs: 20,
      metadata: { environment: 'staging', build: '42', planVersion: 'v1' },
      tests: [
        {
          caseId: 'checkout-total',
          title: 'Checkout total',
          file: 'checkout.spec.ts',
          expectedStatus: 'failed',
          quality: { visual: { state: 'approved' }, accessibility: [] },
          attempts: [{ status: 'failed', durationMs: 20 }],
        },
      ],
    };
    const first = await ingestNormalized(payload);
    const second = await ingestNormalized(payload);
    assert.equal(second.runId, first.runId);
    const run = await getRun(first.runId);
    assert.equal(run.run.metadata.build, '42');
    assert.equal(run.tests[0].case_id, 'checkout-total');
    assert.equal(run.tests[0].outcome, 'expected_failure');
    assert.deepEqual(run.tests[0].quality.visual, { state: 'approved' });
    await assert.rejects(
      () => ingestNormalized({ ...payload, tests: [{ ...payload.tests[0], title: 'Changed' }] }),
      {
        status: 409,
      },
    );
  },
);
