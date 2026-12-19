import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openRunnerExit, runRunnerStep } from './steps.mjs';

const exitStep = 'verified-exit lab @id:GalleryRoot within 1s row 1';

test('remote exit requires a live response and never trusts a disconnected request', async () => {
  const session = { step(raw, { signal }) {
    signal.throwIfAborted();
    assert.fail('Unexpected dispatch');
  } };
  await assert.rejects(runRunnerStep(session, exitStep), /connected direct runner/);
  const response = Object.assign(new EventEmitter(), { destroyed: true });
  await assert.rejects(runRunnerStep(session, exitStep, response), { name: 'AbortError' });
  assert.equal(response.listenerCount('close'), 0);
});

test('remote disconnect aborts only the in-flight exit', async () => {
  const response = new EventEmitter();
  let active;
  const session = {
    async step(raw, { signal }) {
      active = signal;
      await new Promise(resolve => setImmediate(resolve));
      signal.throwIfAborted();
      return { exited: true };
    },
  };
  const pending = runRunnerStep(session, exitStep, response);
  assert.equal(active.aborted, false);
  response.emit('close');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(response.listenerCount('close'), 0);
  const next = new EventEmitter();
  assert.deepEqual(await runRunnerStep(session, exitStep, next), { exited: true });
  next.emit('close');
  assert.equal(active.aborted, false);
  assert.equal(next.listenerCount('close'), 0);
});

test('ordinary steps remain available over polling connections', async () => {
  const session = { step: (...args) => args };
  assert.deepEqual(await runRunnerStep(session, 'see Ready'), ['see Ready']);
});

test('disconnect during protected sign-in releases the helper without publishing a lease', async () => {
  for (const mode of ['close', 'destroyed', 'cleanup failure']) {
    const response = new EventEmitter();
    const events = [];
    const pending = openRunnerExit(response, async signal => {
      events.push('opening');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signal.aborted, mode !== 'destroyed');
      return {
        async close() {
          await new Promise(resolve => setImmediate(resolve));
          events.push('released');
          if (mode === 'cleanup failure') throw Error('Cleanup unverified');
        },
      };
    }, () => events.push('leased'));
    if (mode === 'destroyed') response.destroyed = true;
    else response.emit('close');
    await assert.rejects(pending, mode === 'cleanup failure' ? /Cleanup unverified/ : /disconnected/);
    assert.deepEqual(events, ['opening', 'released']);
    assert.equal(response.listenerCount('close'), 0);
  }
});

test('protected launch requires a live connection and detaches after successful sign-in', async () => {
  const open = async () => ({ close: () => assert.fail('Unexpected cleanup') });
  await assert.rejects(openRunnerExit(undefined, open, assert.fail), /connected direct runner/);
  const response = new EventEmitter();
  const session = await openRunnerExit(response, open, value => value);
  assert.equal(typeof session.close, 'function');
  assert.equal(response.listenerCount('close'), 0);
  response.emit('close');
});
