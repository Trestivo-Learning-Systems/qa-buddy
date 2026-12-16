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
          targets: [{ id, kind: 'windows', templates: [], profiles: [] }],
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
  children[0].kill();
  await once(children[0], 'exit');
  const target = 'app:' + id;
  const { lookup } = await import('./sessions.mjs');
  assert.equal(lookup(target).connectionReady(), false);
  assert((await pairing('/api/pairing/verify', { target })).configured);
  assert.equal(lookup(target).connectionReady(), true);
  assert.equal(launches.length, 2);
  await pairing('/api/pairing/disconnect', { target });
});
