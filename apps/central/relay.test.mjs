import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { runnerRelay } from './relay.mjs';

function worker(service) {
  const child = new EventEmitter();
  child.connected = true;
  child.send = (message) => child.emit(message.relay, message);
  service.attach(child);
  return {
    exit: () => child.emit('exit'),
    async run(op, fields) {
      const relay = randomUUID();
      const reply = once(child, relay);
      child.emit('message', { relay, request: { op, ...fields } });
      const [message] = await reply;
      if (message.error) throw Object.assign(Error(message.error), { status: message.status });
      return message.result;
    },
  };
}

const secret = () => randomBytes(32).toString('hex');
function runner(service, token) {
  const post = async (path, payload, extra = {}) => {
    const req = {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        ...extra,
      },
    };
    const res = new EventEmitter();
    res.writeHead = () => {};
    const reply = once(res, 'done');
    res.end = (data) => {
      res.emit('done', JSON.parse(data));
      res.emit('close');
    };
    await service.handle(req, res, '/api/runner/' + path, async () => Buffer.from(JSON.stringify(payload)));
    return (await reply)[0];
  };
  return { link: (body, extra) => post('link', body, extra), poll: (value = {}) => post('poll', value) };
}

test('codes bind one runner to the matching app, worker and type, without cookie or browser login', async () => {
  const relay = runnerRelay();
  const a = worker(relay),
    b = worker(relay);
  const token = secret(),
    client = runner(relay, token);
  const item = { id: 'desk', kind: 'windows', code: secret() };
  await a.run('prepare', item);
  await assert.rejects(client.poll(), { status: 401 });
  await assert.rejects(client.link(item, { origin: 'https://example.com' }), { status: 403 });
  await assert.rejects(client.link(item, { cookie: 'session' }), { status: 403 });
  await assert.rejects(client.link({ ...item, kind: 'web' }), { status: 401 });
  await assert.rejects(client.link({ ...item, id: 'other' }), { status: 401 });
  await assert.rejects(a.run('claim', item), { status: 425 });
  await a.run('prepare', { ...item, code: 'renewed' });
  await assert.rejects(client.link(item), { status: 401 });
  item.code = 'renewed';
  assert.deepEqual(await client.link(item), { accepted: true });
  await assert.rejects(runner(relay, secret()).link(item), { status: 401 });
  await assert.rejects(b.run('claim', item), { status: 410 });
  assert.equal(await a.run('claim', item), token);
  await assert.rejects(a.run('claim', item), { status: 410 });
  await assert.rejects(b.run('request', { token }), { status: 503 });
  a.exit();
  await assert.rejects(client.poll(), { status: 401 });
  b.exit();
});

test('runner work is delivered once, including across lost polls, timeouts and per-project disconnects', async () => {
  const relay = runnerRelay();
  const a = worker(relay),
    b = worker(relay);
  const token = secret(),
    client = runner(relay, token);
  await a.run('restore', { token });
  await b.run('restore', { token });
  const command = { path: '/session', input: { op: 'step', step: 'click Save' } };
  const request = a.run('request', { token, command, timeout: 1000 });
  const job = await client.poll();
  assert.deepEqual(job.command, command);
  await assert.rejects(b.run('request', { token, command, timeout: 100 }), { status: 409 });
  const waiting = client.poll({ id: 'wrong', status: 200, data: {} });
  await assert.rejects(client.poll(), { status: 409 });
  await a.run('remove', { token });
  await assert.rejects(request, { status: 503 });
  const second = b.run('request', { token, command: { path: '/status' }, timeout: 1000 });
  const next = await waiting;
  assert.notEqual(job.id, next.id);
  assert.equal(next.command.path, '/status');
  const result = { status: 200, data: { ok: true } };
  const finalPoll = client.poll({ id: next.id, ...result });
  assert.deepEqual(await second, result);
  await assert.rejects(b.run('request', { token, command, timeout: 20 }), { status: 503 });
  assert.deepEqual((await finalPoll).command, command);
  const idle = client.poll();
  await new Promise((resolve) => setImmediate(resolve));
  await b.run('remove', { token });
  assert.deepEqual(await idle, { disconnected: true });
  await assert.rejects(client.poll(), { status: 401 });
});
