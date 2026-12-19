import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openRunnerExit, runRunnerStep } from './steps.mjs';
import { JsonLineAgent, openSession } from './engine.mjs';

const exitStep = 'verified-exit lab @id:GalleryRoot within 1s row 1';
const app = { id: 'lab', kind: 'windows', path: 'synthetic', agent: process.execPath,
  profiles: [{ id: 'reader', method: 'existing', verifyText: 'Synthetic reader' }] };

test('exit refuses guest, unmapped target and missing marker before launch', async () => {
  for (const target of [{ ...app, id: 'other' }, { ...app, profiles: [{ id: 'reader', method: 'existing' }] }])
    await assert.rejects(openSession(target, { profile: 'reader', exitStep, execution: 'supervised' }), /identity marker/);
  await assert.rejects(openSession(app, { exitStep, execution: 'supervised' }), /identity marker/);
});

test('a single graceful request requires fresh identity and separate bounded observation', async t => {
  let calls, mode, response;
  t.mock.method(JsonLineAgent.prototype, 'call', async command => {
    const { op } = command;
    calls.push(op);
    const receipt = { windowToken: '7', matched: true };
    if (op === 'launchExit') return {};
    if (mode === 'cancel' && op === 'identity' && calls.length === 3) {
      await new Promise(resolve => setImmediate(resolve));
      response.emit('close');
    }
    if (op === 'identity') return { ...receipt, candidates: 1, partial: false,
      identityReason: 'matched', matched: mode !== 'expired' || calls.length === 2 };
    if (op === 'requestExit') {
      assert.equal(command.name, 'GalleryRoot');
      assert.equal(command.expected, '7');
      if (mode === 'foreign') throw Error('Ownership changed');
      return receipt;
    }
    if (op === 'observeExit') {
      if (mode === 'disconnect' || (mode === 'disconnectAfterPoll' && calls.length > 5))
        throw Error('Agent disconnected');
      if (mode === 'firstTimeout') throw Error('Native agent timed out');
      if (mode === 'prompt') throw Error('Unexpected prompt');
      if (mode === 'changed') return { ...receipt, windowToken: '8' };
      return { ...receipt, matched: mode === 'success' && calls.length > 5 };
    }
    assert.equal(op, 'close');
    return { cleanup: 'closed' };
  });
  for (mode of ['success', 'expired', 'foreign', 'prompt', 'changed', 'timeout', 'firstTimeout', 'disconnect', 'disconnectAfterPoll', 'cancel']) {
    calls = [];
    const session = await openSession(app, { profile: 'reader', exitStep, execution: 'supervised' });
    try {
      if (mode === 'cancel') {
        response = new EventEmitter();
        await assert.rejects(runRunnerStep(session, exitStep, response), { name: 'AbortError' });
        assert.deepEqual(calls, ['launchExit', 'identity', 'identity']);
        assert.equal(response.listenerCount('close'), 0);
      } else if (mode === 'success') assert.deepEqual(await session.step(exitStep), { exited: true });
      else await assert.rejects(session.step(exitStep), error => {
        assert.equal(error.exitAssertionRan === true, ['disconnectAfterPoll', 'timeout'].includes(mode), mode);
        if (mode.startsWith('disconnect')) assert.match(error.message, /disconnected/);
        if (mode === 'firstTimeout') assert.match(error.message, /Native agent timed out/);
        if (mode === 'changed') assert.match(error.message, /window changed/);
        if (mode === 'prompt') assert.match(error.message, /Unexpected prompt/);
        return true;
      });
      await assert.rejects(session.step(exitStep), /approved exit/);
    } finally {
      await session.close();
      assert.equal(calls.at(-1), 'close');
      assert.equal(calls.filter(c => c === 'requestExit').length, ['cancel','expired'].includes(mode) ? 0 : 1);
      if (mode === 'success') assert.deepEqual(calls.slice(-3), ['observeExit','observeExit','close']);
    }
  }
});

test('exit sessions reject unattended and visible execution before starting the agent', async () => {
  for (const execution of [undefined, 'unattended', 'visible'])
    await assert.rejects(openSession(app, { profile: 'reader', exitStep, execution }), /reviewed disposable/);
});

test('failed sign-in retains authentication status and reports only confirmed cleanup', async t => {
  let cleanup;
  t.mock.method(JsonLineAgent.prototype, 'call', async ({ op }) => {
    if (op === 'launchExit') return {};
    if (op === 'identity') return { matched: false };
    assert.equal(op, 'close');
    if (!cleanup) throw Error('Session still running');
    return { cleanup };
  });
  for (cleanup of ['closed', 'none', undefined]) {
    await assert.rejects(openSession(app, { profile: 'reader', exitStep, execution: 'supervised' }),
      { authRequired: true, exitCleanupConfirmed: cleanup === 'closed' });
  }
});

test('close delivery and observation share the entire reviewed deadline', async t => {
  let now = 0, deliveryMs, observed;
  t.mock.method(performance, 'now', () => now);
  const step = exitStep.replace('1s', '30s');
  t.mock.method(JsonLineAgent.prototype, 'call', async (command, timeout) => {
    const receipt = { windowToken: '7', matched: true };
    switch (command.op) {
      case 'launchExit': return {};
      case 'identity': return { ...receipt, candidates: 1, partial: false, identityReason: 'matched' };
      case 'requestExit':
        assert.equal(command.timeoutMs, 30000);
        assert.equal(timeout, 30000);
        now += deliveryMs;
        return receipt;
      case 'observeExit':
        observed++;
        assert.equal(timeout, 30000 - deliveryMs);
        now += 20;
        return receipt;
      case 'close': return { cleanup: 'closed' };
      default: assert.fail(command.op);
    }
  });
  for (deliveryMs of [27000, 29990, 30001]) {
    observed = 0;
    const session = await openSession(app, { profile: 'reader', exitStep: step, execution: 'supervised' });
    try {
      if (deliveryMs === 27000) assert.deepEqual(await session.step(step), { exited: true });
      else await assert.rejects(session.step(step), error => {
        assert.match(error.message, /Exit timed out/);
        assert.equal(error.exitAssertionRan, undefined);
        return true;
      });
      assert.equal(observed, deliveryMs >= 30000 ? 0 : 1);
    } finally {
      await session.close();
    }
  }
});

test('disconnect during identity verification stops polling and releases the protected helper once', async t => {
  const response = new EventEmitter();
  const calls = [];
  t.mock.method(JsonLineAgent.prototype, 'call', async ({ op }) => {
    calls.push(op);
    if (op === 'launchExit') return {};
    if (op === 'identity') {
      await new Promise(resolve => setImmediate(resolve));
      response.emit('close');
      return { matched: true, candidates: 1, windowToken: '7', identityReason: 'matched' };
    }
    assert.equal(op, 'close');
    return { cleanup: 'none' };
  });
  const previous = process.env.QA_BUDDY_WINDOWS_HANDOFF_MS;
  process.env.QA_BUDDY_WINDOWS_HANDOFF_MS = '5000';
  try {
    await assert.rejects(openRunnerExit(response, signal => openSession(app, {
      profile: 'reader', exitStep, execution: 'supervised', signal,
    }), () => assert.fail('Disconnected lease')), { name: 'AbortError', exitCleanupConfirmed: false });
    assert.deepEqual(calls, ['launchExit', 'identity', 'close']);
    assert.equal(response.listenerCount('close'), 0);
  } finally {
    if (previous === undefined) delete process.env.QA_BUDDY_WINDOWS_HANDOFF_MS;
    else process.env.QA_BUDDY_WINDOWS_HANDOFF_MS = previous;
  }
});
