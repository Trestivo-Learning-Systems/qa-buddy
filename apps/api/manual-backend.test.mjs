import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

test('manual Windows plans require fresh authenticated status for the configured application', async (t) => {
  const folder = await mkdtemp(resolve('.manual-status-'));
  const file = resolve(folder, 'apps.json');
  const tokenEnv = 'PACK_RUNNER_FIXTURE_' + process.pid;
  const original = process.env.PACK_APPS_FILE;
  t.after(async () => {
    delete process.env[tokenEnv];
    if (original === undefined) delete process.env.PACK_APPS_FILE;
    else process.env.PACK_APPS_FILE = original;
    await rm(folder, { recursive: true, force: true });
  });
  const id = 'inventory';
  const target = 'app:' + id;
  const endpoint = 'http://127.0.0.1:4180';
  await writeFile(file, JSON.stringify([{ id, kind: 'windows', endpoint, tokenEnv }]));
  process.env.PACK_APPS_FILE = file;
  process.env[tokenEnv] = randomBytes(32).toString('hex');
  const { coveragePreview, execute, verifyTabPlan } = await import('./planner.mjs');
  const { lookup } = await import('./sessions.mjs');
  const app = lookup(target).public;
  const script = 'exact-tab-selection @id:Pages = Inventory';
  const check = () => verifyTabPlan(target, script);
  let backend = 'uia3';
  let issues = [];
  let calls = 0;
  const operations = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['x-qa-app-id'], id);
    assert.ok(options.headers.authorization === 'Bearer ' + process.env[tokenEnv]);
    if (url.href === endpoint + '/session') {
      operations.push(JSON.parse(options.body).op);
      return Response.json({ id: 'lease', backend });
    }
    calls++;
    assert.equal(url.href, endpoint + '/status');
    if (backend === 'offline') throw Error('offline');
    return Response.json({ ok: true, issues, targets: [
      { id: 'other', kind: 'windows', backend: 'uia3', templates: [] },
      { id, kind: 'windows', backend, templates: [] },
    ] });
  });
  await check();
  assert.equal(app.backend, 'uia3');
  const plan = { target, mode: 'standard', script };
  const [result] = await execute(plan);
  assert.equal(result.attempts[0].status, 'passed');
  assert.deepEqual(operations.splice(0), ['open', 'step', 'close']);
  backend = 'uia2';
  await assert.rejects(execute(plan), /UIA2.*UIA3/);
  assert.deepEqual(operations, ['open', 'close']);
  assert.equal(app.backend, 'uia2');
  await assert.rejects(check, /UIA2.*UIA3/);
  assert.equal(app.backend, 'uia2');
  backend = undefined;
  await assert.rejects(check, /unknown.*UIA3/);
  backend = 'uia3';
  issues = ['Unavailable'];
  await assert.rejects(check, /unknown.*UIA3/);
  issues = [];
  await check();
  backend = 'offline';
  await assert.rejects(check, /Runner unavailable/);
  assert.equal(app.backend, undefined);
  await verifyTabPlan(target, 'exact-button-text @id:Print = Print');
  assert.equal(calls, 6);

  const button = 'exact-button-text @id:Print = Print';
  const mixed = 'edge: ' + script + '\n' + button;
  await verifyTabPlan(target, mixed, 'standard');
  assert.equal(calls, 6);
  assert.equal(coveragePreview(mixed, 'standard', target).ready, true);
  backend = 'uia2';
  operations.length = 0;
  const tests = await execute({ ...plan, script: mixed });
  assert.deepEqual(tests.map(test => test.title), [button]);
  assert.equal(tests[0].attempts[0].status, 'passed');
  assert.deepEqual(operations, ['open', 'step', 'close']);
  for (const mode of ['both', 'adversarial']) {
    await assert.rejects(verifyTabPlan(target, mixed, mode), /UIA2.*UIA3/);
    assert.throws(() => coveragePreview(mixed, mode, target), /UIA2.*UIA3/);
  }

  const requests = [];
  t.mock.method(globalThis, 'fetch', async () => {
    const pending = Promise.withResolvers();
    requests.push((backend) => pending.resolve(Response.json({
      ok: true, issues: [], targets: [{ id, kind: 'windows', backend, templates: [] }],
    })));
    return pending.promise;
  });
  const preview = async () => {
    await check();
    return coveragePreview(script, 'standard', target).ready;
  };
  for (const first of [0, 1]) {
    const plans = Promise.all([preview(), preview()]);
    assert.equal(requests.length, 2);
    assert.equal(app.backend, undefined);
    requests[first]('uia3');
    await new Promise(resolve => setImmediate(resolve));
    requests[1 - first]('uia3');
    assert.deepEqual(await plans, [true, true]);
    assert.equal(app.backend, 'uia3');
    requests.length = 0;
  }
  const older = assert.rejects(preview(), /verification changed/);
  const newer = assert.rejects(preview(), /UIA2.*UIA3/);
  requests[0]('uia3');
  requests[1]('uia2');
  await Promise.all([older, newer]);
  assert.equal(app.backend, 'uia2');
});
