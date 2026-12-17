import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import pg from 'pg';
import { orderSandbox } from './order-sandbox.mjs';
import { gate } from './release-gate.mjs';

const env = process.env;
if (!env.PACK_TEST_DATABASE_URL) throw Error('Set PACK_TEST_DATABASE_URL to a disposable PostgreSQL database.');
const url = new URL(env.PACK_TEST_DATABASE_URL);
const admin = new pg.Client({ connectionString: url.href });
await admin.connect();
const schema = 'rehearsal_' + randomUUID().replaceAll('-', '');
const dir = await mkdtemp(join(tmpdir(), 'qa-rehearsal-'));
const original = process.cwd();
let box, db;
try {
  await admin.query('CREATE SCHEMA ' + schema);
  url.searchParams.set('options', '-c search_path=' + schema);
  process.chdir(dir);
  box = await orderSandbox();
  const { target, token } = box;
  const file = join(dir, 'outcomes.json');
  await writeFile(file, JSON.stringify([{ name: 'dispatched', target, type: 'api',
    url: target + 'shipment', tokenEnv: 'PACK_OUTCOME_SAMPLE', field: 'shipped', equals: true }]));
  for (const key of Object.keys(env)) if (/^(PACK_|QA_BUDDY_)/.test(key)) delete env[key];
  Object.assign(env, { DATABASE_URL: url.href, PACK_TARGETS: target, PACK_AUTH_STATE_KEY: randomUUID(),
    PACK_CALLBACK_TOKEN: randomUUID(), PACK_OUTCOMES_FILE: file, PACK_OUTCOME_SAMPLE: token,
    PACK_FIXTURE_URL: target + 'fixtures', PACK_FIXTURE_TOKEN: token });
  ({ db } = await import('../apps/api/db.mjs'));
  const { campaigns } = await import('../apps/api/campaigns.mjs');
  const start = Date.now();
  const environment = 'sandbox';
  const item = await campaigns('POST', '/api/campaigns', {
    target, name: 'Shipping verification', agent: 'Local', mode: 'standard', source: 'docs',
    output: 'JSON', fixture: 'managed', environment, build: 'broken', limit: 2,
    testOptions: { checks: { api: true } },
    script: 'api GET /health | status 200 | json /ready = true\nfill Reference = {{caseId}} | click Submit order | see Submitted | outcome dispatched {{caseId}}',
  });
  const path = '/api/campaigns/' + item.id;
  async function wait() {
    for (let i = 0; i < 300; i++) {
      const state = await campaigns('GET', path);
      if (!['testing','reporting'].includes(state.status)) {
        assert.equal(box.active(), 0);
        assert.equal(box.cleaned(), state.round);
        return state;
      }
      await delay(200);
    }
    throw Error('Timed out waiting for the order campaign.');
  }
  const broken = await wait();
  assert.equal(broken.status, 'waiting', broken.error);
  assert.equal(broken.results[0].failed, 1);
  assert.match(broken.results[0].failures[0].error.message, /Business outcome did not match/);
  assert.equal(gate(broken, { campaign: item.id, environment, build: 'broken', round: 1 }).ready, false);
  console.log('Round 1 blocked. The screen said Submitted but shipping had no dispatch. Cleanup confirmed.');
  box.fix();
  await campaigns('POST', path + '/ready', { previousBuild: 'broken', build: 'fixed', environment, round: 1 },
    'Bearer ' + env.PACK_CALLBACK_TOKEN);
  const fixed = await wait();
  const verdict = gate(fixed, { campaign: item.id, environment, build: 'fixed', round: 2 });
  assert.equal(verdict.ready, true, verdict.problems.join(', '));
  console.log('Round 2 ready. API, receipt, shipping and cleanup verified in ' + (Date.now() - start) + ' ms total.');
} finally {
  box?.close();
  process.chdir(original);
  await db?.end();
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await admin.end();
  await rm(dir, { recursive: true, force: true });
}
