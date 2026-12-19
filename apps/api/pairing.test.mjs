import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const original = process.cwd();
const sandbox = await mkdtemp(join(tmpdir(), 'qa-buddy-pairing-'));
process.chdir(sandbox);
process.env.PACK_AUTH_STATE_KEY = randomBytes(32).toString('hex');
const { pairing, setTunnelLauncherForTest } = await import('./pairing.mjs');
test.after(async () => {
  process.chdir(original);
  await rm(sandbox, { recursive: true, force: true });
});

test('pairs a loopback runner, encrypts the secret, verifies and disconnects', async (t) => {
  const id = 'paired-' + randomUUID().slice(0, 8);
  let paired = false;
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/status')
      return res.end(
        JSON.stringify({
          ok: true,
          busy: false,
          targets: [
            {
              id,
              kind: 'web',
              templates: ['login'],
              profiles: [{ id: 'reader', label: 'Reader', method: 'password', mfa: true, challenge: 'push' }],
            },
          ],
        }),
      );
    if (req.method !== 'POST' || req.url !== '/pair' || req.headers.origin)
      return res.writeHead(400).end('{}');
    if (paired || !/^[A-F0-9]{32}$/.test(req.headers['x-qa-pair-code'] || ''))
      return res.writeHead(401).end(JSON.stringify({ error: 'Pairing code rejected.' }));
    paired = true;
    res.end(JSON.stringify({ ok: true, token: 'x'.repeat(32) }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const started = await pairing('/api/pairing/start', {
    id,
    label: 'Unit runner',
    kind: 'web',
    endpoint,
  });
  assert.match(started.code, /^[A-F0-9]{32}$/);
  const finished = await pairing('/api/pairing/finish', { code: started.code });
  assert.equal(finished.runner.target, 'app:' + id);
  const status = await pairing('/api/pairing/verify', { target: 'app:' + id });
  assert.equal(status.configured, true);
  assert.deepEqual(status.profiles, [
    { id: 'reader', label: 'Reader', method: 'password', mfa: true, challenge: 'push' },
  ]);
  assert.deepEqual(finished.runner.profiles, status.profiles);
  assert.deepEqual(finished.runner.templates, ['login']);
  assert(!String(await readFile('data/paired-runners.enc')).includes('x'.repeat(32)));
  await assert.rejects(pairing('/api/pairing/finish', { code: started.code }), /expired/);
  await pairing('/api/pairing/disconnect', { target: 'app:' + id });
});
test('rejects public endpoints', async () =>
  await assert.rejects(
    pairing('/api/pairing/start', {
      id: 'nope',
      label: 'Nope',
      kind: 'windows',
      endpoint: 'http://example.com:4180',
    }),
    /loopback/,
  ));

test('accepts only configured SSH aliases for managed tunnels', async () => {
  process.env.PACK_RUNNER_SSH_HOSTS = 'qa-windows';
  const id = 'managed-' + randomUUID().slice(0, 8);
  const started = await pairing('/api/pairing/start', {
    id,
    label: 'Managed Windows',
    kind: 'windows',
    tunnel: { host: 'qa-windows', remotePort: 4180 },
  });
  assert.match(started.code, /^[A-F0-9]{32}$/);
  await assert.rejects(
    pairing('/api/pairing/start', {
      id: id + '-other',
      label: 'Unapproved host',
      kind: 'windows',
      tunnel: { host: 'unapproved-host', remotePort: 4180 },
    }),
    /configured/,
  );
  await assert.rejects(
    pairing('/api/pairing/start', {
      id: id + '-endpoint',
      label: 'Credential endpoint',
      kind: 'windows',
      endpoint: 'http://user:password@127.0.0.1:4180/',
    }),
    /plain loopback/,
  );
  delete process.env.PACK_RUNNER_SSH_HOSTS;
});

test('keeps a code only when the runner connection was refused', async (t) => {
  const id = 'retry-' + randomUUID().slice(0, 8);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const started = await pairing('/api/pairing/start', {
    id,
    label: 'Late runner',
    kind: 'web',
    endpoint: `http://127.0.0.1:${port}`,
  });
  await assert.rejects(pairing('/api/pairing/finish', { code: started.code }), /unavailable/);
  const server = createServer((req, res) => {
    if (req.url === '/pair') return res.end(JSON.stringify({ ok: true, token: 'y'.repeat(32) }));
    res.end(
      JSON.stringify({ ok: true, busy: false, targets: [{ id, kind: 'web', templates: [], profiles: [] }] }),
    );
  }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const finished = await pairing('/api/pairing/finish', { code: started.code });
  assert.equal(finished.runner.target, 'app:' + id);
  await pairing('/api/pairing/disconnect', { target: 'app:' + id });
});

test('pairs through a ready managed-tunnel fake and closes it on disconnect', async (t) => {
  const id = 'ssh-' + randomUUID().slice(0, 8);
  const launches = [];
  const servers = [];
  const children = [];
  process.env.PACK_RUNNER_SSH_HOSTS = 'qa-windows';
  setTunnelLauncherForTest((host, localPort, remotePort) => {
    launches.push({ host, localPort, remotePort });
    const child = new EventEmitter();
    children.push(child);
    child.stderr = new EventEmitter();
    const server = createServer((req, res) => {
      if (req.url === '/pair') return res.end(JSON.stringify({ ok: true, token: 'z'.repeat(32) }));
      res.end(
        JSON.stringify({
          ok: true,
          busy: false,
          issues: [],
          targets: [{ id, kind: 'windows', backend: launches.length === 1 ? 'uia2' : 'uia3', templates: [], profiles: [] }],
        }),
      );
    }).listen(localPort, '127.0.0.1');
    servers.push(server);
    child.kill = () => server.close(() => child.emit('exit', 0));
    return child;
  });
  t.after(() => {
    setTunnelLauncherForTest();
    delete process.env.PACK_RUNNER_SSH_HOSTS;
    for (const server of servers) server.close();
  });
  const started = await pairing('/api/pairing/start', {
    id,
    label: 'SSH fake',
    kind: 'windows',
    tunnel: { host: 'qa-windows', remotePort: 4180 },
  });
  const finished = await pairing('/api/pairing/finish', { code: started.code });
  assert.equal(finished.runner.target, 'app:' + id);
  assert.deepEqual(
    launches.map(({ host, remotePort }) => ({ host, remotePort })),
    [{ host: 'qa-windows', remotePort: 4180 }],
  );
  const target = 'app:' + id;
  const { lookup } = await import('./sessions.mjs');
  assert.equal(lookup(target).public.backend, 'uia2');
  children[0].kill();
  await once(children[0], 'exit');
  assert.equal(lookup(target).public.backend, undefined);
  assert.equal(lookup(target).connectionReady(), false);
  assert((await pairing('/api/pairing/verify', { target })).configured);
  assert.equal(lookup(target).public.backend, 'uia3');
  assert.equal(lookup(target).connectionReady(), true);
  assert.equal(launches.length, 2);
  const { parse } = await import('./planner.mjs');
  const script = 'exact-tab-selection @id:Workspace = Project list';
  const app = lookup(target);
  assert.equal(parse(script, app.public).length, 1);
  children[1].kill();
  await once(children[1], 'exit');
  assert.equal(app.connectionReady(), false);
  assert.equal(app.public.backend, undefined);
  assert.throws(() => parse(script, app.public), /unknown.*UIA3/);
  await pairing('/api/pairing/disconnect', { target });
});

for (const [kind, backend] of [['web'], ['electron'], ['macos'], ['windows', 'uia3'], ['windows', 'uia2']]) {
  test(`overlapping ${kind} verifications with ${backend ?? 'no backend'} confirmed last`, async (t) => {
    const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
    const id = 'parallel-' + randomUUID().slice(0, 8);
    const app = registerPairedRunner({
      id, kind, endpoint: 'http://127.0.0.1:4180', token: randomBytes(32).toString('hex'),
    });
    const { target } = app;
    t.after(() => unregisterPairedRunner(target));
    const started = Promise.withResolvers();
    const held = Promise.withResolvers();
    const status = (busy, reported) => Response.json({
      ok: true, busy, issues: [], targets: [{ id, kind, backend: reported, templates: [] }],
    });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url.pathname, '/status');
      if (++calls === 1) {
        started.resolve();
        return held.promise;
      }
      return status(false, backend);
    });
    const first = pairing('/api/pairing/verify', { target });
    await started.promise;
    const second = await pairing('/api/pairing/verify', { target });
    held.resolve(status(true, kind === 'windows' ? 'uia3' : undefined));
    assert.equal(second.busy, false);
    assert.equal(second.configured, true);
    assert.equal(second.backend, backend);
    if (backend === 'uia2') {
      await assert.rejects(first, { status: 409 });
    } else {
      const earlier = await first;
      assert.equal(earlier.busy, true);
      assert.equal(earlier.configured, true);
      assert.equal(earlier.backend, backend);
    }
    assert.equal(app.backend, backend);
  });
}

test('Windows tab readiness requires successful verification after restart or failed status', async (t) => {
  const { lookup, unregisterPairedRunner } = await import('./sessions.mjs');
  const { parse } = await import('./planner.mjs');
  const { classify } = await import('../dashboard/migration-cases.js');
  const id = 'desktop-' + randomUUID().slice(0, 8);
  const target = 'app:' + id;
  let backend = 'uia3';
  let issues = ['Desktop unavailable'];
  let failing = false;
  let holdStatus;
  const server = createServer((req, res) => {
    if (req.url === '/pair') return res.end(JSON.stringify({ ok: true, token: randomBytes(32).toString('hex') }));
    if (failing) return res.writeHead(503).end('{}');
    const body = JSON.stringify({ ok: true, issues, targets: [{ id, kind: 'windows', backend, templates: [] }] });
    if (holdStatus) return holdStatus(() => res.end(body));
    res.end(body);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { code } = await pairing('/api/pairing/start', {
    id, kind: 'windows', endpoint: 'http://127.0.0.1:' + server.address().port,
  });
  await pairing('/api/pairing/finish', { code });
  const script = 'exact-tab-selection @id:Workspace = Project list';
  function check(expected) {
    const app = lookup(target).public;
    assert.equal(app.backend, expected);
    const item = { script, reviewed: true, selected: true };
    classify([item], app);
    assert.equal(item.status, expected === 'uia3' ? 'Ready' : 'Review');
    assert.equal(item.selected, expected === 'uia3');
    if (expected === 'uia2') assert.throws(() => parse(script, app), /UIA2.*UIA3/);
    else if (!expected) assert.throws(() => parse(script, app), /unknown.*UIA3/);
    else assert.equal(parse(script, app).length, 1);
  }
  check(undefined);
  for (const blocked of [['Desktop unavailable'], undefined, [null], 'invalid']) {
    issues = [];
    await pairing('/api/pairing/verify', { target });
    check('uia3');
    issues = blocked;
    const result = await pairing('/api/pairing/verify', { target });
    assert.equal(result.configured, true);
    assert.ok(result.issues.length);
    assert.equal(result.backend, undefined);
    check(undefined);
  }
  issues = [];
  await pairing('/api/pairing/verify', { target });
  check('uia3');
  backend = 'uia2';
  unregisterPairedRunner(target);
  const fresh = await import('./pairing.mjs?restart=' + randomUUID());
  await fresh.restorePairings();
  check(undefined);
  await fresh.pairing('/api/pairing/verify', { target });
  check('uia2');
  backend = 'uia3';
  await fresh.pairing('/api/pairing/verify', { target });
  check('uia3');
  backend = 'uia2';
  failing = true;
  await assert.rejects(fresh.pairing('/api/pairing/verify', { target }), /Runner status failed/);
  check(undefined);
  failing = false;
  backend = 'uia3';
  await fresh.pairing('/api/pairing/verify', { target });
  check('uia3');
  // A slow UIA3 response must not reapprove the target after a newer failure.
  const held = new Promise((resolve) => { holdStatus = resolve; });
  const previous = fresh.pairing('/api/pairing/verify', { target });
  const release = await held;
  holdStatus = undefined;
  check(undefined);
  backend = 'uia2';
  failing = true;
  await assert.rejects(fresh.pairing('/api/pairing/verify', { target }), /Runner status failed/);
  check(undefined);
  release();
  await assert.rejects(previous, /verification changed/);
  check(undefined);
  failing = false;
  for (const expected of ['uia2', 'uia3', undefined, 'uia3']) {
    backend = expected;
    await fresh.pairing('/api/pairing/verify', { target });
    check(expected);
  }
  await fresh.pairing('/api/pairing/disconnect', { target });
});

test('live Windows discovery and snapshots revoke stale tab readiness after runner restart', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner, session } = await import('./sessions.mjs');
  const { parse } = await import('./planner.mjs');
  const { classify } = await import('../dashboard/migration-cases.js');
  const id = 'workbench-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Workbench', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'),
  });
  const { target } = app;
  t.after(() => unregisterPairedRunner(target));
  let observation;
  let holdStatus;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/status') {
      if (holdStatus) await holdStatus;
      return Response.json({ ok: true, issues: [], targets: [{ id, kind: 'windows', backend: 'uia3', templates: [] }] });
    }
    assert.equal(url.pathname, '/session');
    const { op } = JSON.parse(options.body);
    if (op === 'open') return Response.json({ id: 'session' });
    if (op === 'close') return Response.json({ cleanup: 'closed' });
    return Response.json({ op, ...observation });
  });
  const verify = () => pairing('/api/pairing/verify', { target });
  const script = 'exact-tab-selection @id:Workspace = Project list';
  const driver = await session(target, 'supervised', false, undefined, false, {}, true);
  try {
    for (const op of ['discover', 'snapshot', 'inspect']) {
      await verify();
      observation = { pending: true };
      await driver.discover();
      assert.equal(app.backend, 'uia3');
      assert.equal(parse(script, app).length, 1);
      observation = { pending: true, backend: 'uia2' };
      const result = op === 'discover' ? await driver.discover() : await driver.snapshot(op === 'inspect');
      assert.equal(result.op, op);
      assert.equal(app.backend, 'uia2');
      assert.throws(() => parse(script, app), /UIA2.*UIA3/);
      const item = { script, reviewed: true, selected: true };
      classify([item], app);
      assert.equal(item.status, 'Review');
      assert.equal(item.selected, false);
      observation = { backend: 'uia3' };
      await driver.snapshot();
      assert.equal(app.backend, undefined);
    }
    await verify();
    observation = {};
    await driver.snapshot();
    assert.equal(app.backend, undefined);

    let release;
    holdStatus = new Promise((resolve) => { release = resolve; });
    const stale = verify();
    observation = { backend: 'uia2' };
    await driver.snapshot(true);
    release();
    await assert.rejects(stale, /verification changed/);
    assert.equal(app.backend, 'uia2');
  } finally {
    await driver.close();
  }
});

test('campaign checks each Windows lease before sending actions after a runner restart', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { execute } = await import('./planner.mjs');
  const id = 'editor-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Editor', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'), backend: 'uia3',
  });
  t.after(() => unregisterPairedRunner(app.target));
  const calls = [];
  let backend = 'uia2';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/status')
      return Response.json({ ok: true, issues: [], targets: [{ id, kind: 'windows', backend, templates: [] }] });
    assert.equal(url.pathname, '/session');
    const { op } = JSON.parse(options.body);
    calls.push(op);
    return Response.json(op === 'open' ? { id: 'lease', backend } : {});
  });
  const run = (script) => execute({ target: app.target, mode: 'standard', script });
  const verify = () => pairing('/api/pairing/verify', { target: app.target });
  const plan = 'click Preview | exact-tab-selection @id:Workspace = Project list';
  await assert.rejects(run(plan), /UIA2.*UIA3/);
  assert.deepEqual(calls.splice(0), ['open', 'close']);
  assert.equal(app.backend, 'uia2');
  await assert.rejects(run(plan), /UIA2.*UIA3/);
  await run('exact-button-text @id:Export = Print');
  assert.deepEqual(calls.splice(0), ['open', 'step', 'close']);

  backend = 'uia3';
  await verify();
  backend = undefined;
  await assert.rejects(run(plan), /unknown.*UIA3/);
  assert.equal(app.backend, undefined);
  assert.deepEqual(calls.splice(0), ['open', 'close']);

  backend = 'uia3';
  await verify();
  const [result] = await run(plan.replace('@id:Workspace', '@scope:Main/Workspace'));
  assert.equal(result.attempts[0].status, 'passed');
  assert.deepEqual(calls, ['open', 'step', 'step', 'close']);
});

test('failed verification after a Windows lease closes preserves release coverage and blocks replay', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { executePlan } = await import('./planner.mjs');
  const { evaluateRelease } = await import('./release.mjs');
  const id = 'reports-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Reports', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'), backend: 'uia3',
  });
  t.after(() => unregisterPairedRunner(app.target));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/status') return Response.json({ ok: false }, { status: 503 });
    assert.equal(url.pathname, '/session');
    const { op } = JSON.parse(options.body);
    calls.push(op);
    return Response.json(op === 'open' ? { id: 'lease', backend: 'uia3' } : {});
  });
  const item = {
    target: app.target, mode: 'standard', release: { verified: true },
    script: 'exact-tab-selection @id:Reports = Summary\nedge: exact-name @id:Footer = Ready',
  };
  const { tests, scenarios } = await executePlan(item);
  assert.deepEqual(calls.splice(0), ['open', 'step', 'close']);
  await assert.rejects(pairing('/api/pairing/verify', { target: app.target }), { status: 503 });
  assert.equal(app.backend, undefined);
  await assert.rejects(executePlan(item), /unknown.*UIA3/);
  assert.deepEqual(calls, []);
  assert.deepEqual(scenarios.map(({ edge }) => edge), [false, true]);
  const release = evaluateRelease(item, tests, scenarios);
  assert.equal(release.state, 'ready');
  assert.equal(release.coverage[0].planned, 1);
  assert.equal(release.coverage[0].completed, 1);
});

test('planning checks the live paired backend without a discovery or a lease', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { planningBackend } = await import('./pairing.mjs');
  const { learn } = await import('./planner.mjs');
  const id = 'workspace-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Workspace', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'), backend: 'uia3',
  });
  t.after(() => unregisterPairedRunner(app.target));
  let backend = 'uia3';
  let probes = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.pathname, '/status');
    probes++;
    return Response.json({ ok: true, issues: [], targets: [{ id, kind: 'windows', backend, templates: [] }] });
  });
  const draft = (docs) => learn({ target: app.target, mode: 'standard', source: 'docs', docs, agent: 'Local' });
  const script = 'click Preview | exact-tab-selection @id:Pages = Inventory';
  assert.deepEqual(await planningBackend(app.target), { backend: 'uia3' });
  backend = 'uia2';
  assert.equal(app.backend, 'uia3');
  await assert.rejects(draft(script), /UIA2.*UIA3/);
  assert.equal(app.backend, 'uia2');
  await draft('exact-button-text @id:Print = Print report');
  assert.equal(probes, 2);
  backend = undefined;
  await assert.rejects(draft(script), /unknown.*UIA3/);
  backend = 'uia3';
  assert.equal((await draft(script)).coverage.ready, true);
  assert.equal(probes, 4);
});

test('remote tab planning requires boolean success and one unambiguous application', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { learn } = await import('./planner.mjs');
  const id = 'editor-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Editor', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'),
  });
  t.after(() => unregisterPairedRunner(app.target));
  const target = { id, kind: 'windows', backend: 'uia3', templates: [] };
  const legacy = { ...target, backend: 'uia2' };
  const other = { ...legacy, id: id + '-other' };
  const valid = { ok: true, issues: [], targets: [other, target] };
  let status;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.pathname, '/status');
    return Response.json(status);
  });
  const draft = () => learn({
    target: app.target, mode: 'standard', source: 'docs', agent: 'Local',
    docs: 'exact-tab-selection @id:Sections = Outline',
  });
  for (const invalid of [
    null,
    ...['false', 'true', 1, {}, false, undefined].map(ok => ({ ...valid, ok })),
    ...[[target, legacy], [legacy, target], [target, target], [target, { ...target, kind: 'web' }]]
      .map(targets => ({ ...valid, targets })),
  ]) {
    status = valid;
    assert.equal((await draft()).coverage.ready, true);
    assert.equal(app.backend, 'uia3');
    status = invalid;
    await assert.rejects(draft(), { status: 502 });
    assert.equal(app.backend, undefined);
  }
  status = { ...valid, targets: [other] };
  await assert.rejects(draft(), /unknown.*UIA3/);
  status = valid;
  assert.equal((await draft()).coverage.ready, true);
});

test('pending status hides planning readiness without cancelling a confirmed UIA3 lease', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { execute } = await import('./planner.mjs');
  const id = 'viewer-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Viewer', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'), backend: 'uia3',
  });
  t.after(() => unregisterPairedRunner(app.target));
  const opened = Promise.withResolvers();
  const checking = Promise.withResolvers();
  const lease = Promise.withResolvers();
  const status = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/status') {
      checking.resolve();
      return status.promise;
    }
    assert.equal(url.pathname, '/session');
    const { op } = JSON.parse(options.body);
    calls.push(op);
    if (op === 'open') {
      opened.resolve();
      return lease.promise;
    }
    return Response.json({});
  });
  const plan = { target: app.target, mode: 'standard', script: 'exact-tab-selection @id:Pages = Inventory' };
  const campaign = execute(plan);
  await opened.promise;
  const verification = pairing('/api/pairing/verify', { target: app.target });
  await checking.promise;
  try {
    assert.equal(app.backend, undefined);
    await assert.rejects(execute(plan), /unknown.*UIA3/);
    lease.resolve(Response.json({ id: 'lease', backend: 'uia3' }));
    const [result] = await campaign;
    assert.equal(result.attempts[0].status, 'passed');
    assert.deepEqual(calls, ['open', 'step', 'close']);
  } finally {
    status.resolve(Response.json({ ok: true, issues: [], targets: [{ id, kind: 'windows', backend: 'uia3', templates: [] }] }));
    await verification;
  }
  assert.equal(app.backend, 'uia3');
});

test('knowledge approval returns validated coverage when runner verification changes during save', async (t) => {
  const { registerPairedRunner, unregisterPairedRunner } = await import('./sessions.mjs');
  const { approveKnowledge, shareKnowledge } = await import('./knowledge.mjs');
  const { planningBackend } = await import('./pairing.mjs');
  const id = 'editor-' + randomUUID().slice(0, 8);
  const app = registerPairedRunner({
    id, kind: 'windows', label: 'Editor', endpoint: 'http://127.0.0.1:4180',
    token: randomBytes(32).toString('hex'), backend: 'uia3',
  });
  const target = app.target;
  t.after(() => {
    shareKnowledge(undefined);
    unregisterPairedRunner(target);
  });
  let backend = 'uia3';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, issues: [], targets: [{ id, kind: 'windows', backend, templates: [] }] }));
  const version = 'revision';
  let journal = { versions: [{ id: version, evidence: 'Sample', requirements: [] }] };
  let writes = 0;
  shareKnowledge({
    async query(sql, params) {
      if (sql.startsWith('SELECT')) return { rows: [{ version: 1, journal: structuredClone(journal) }] };
      assert.match(sql, /^UPDATE learning_journals/);
      writes++;
      journal = structuredClone(params[1]);
      backend = 'uia2';
      await planningBackend(target);
      return { rowCount: 1 };
    },
  });
  const input = { target, version, plan: 'exact-tab-selection @id:Sections = Reports' };
  const result = await approveKnowledge(input);
  assert.equal(app.backend, 'uia2');
  assert.deepEqual(result.approved, journal.approved);
  assert.equal(result.coverage.ready, true);
  assert.equal(result.coverage.scenarios, 1);
  await assert.rejects(approveKnowledge(input), /UIA2.*UIA3/);
  assert.equal(writes, 1);
});
