import test from 'node:test';
import assert from 'node:assert/strict';
import { setupStatus, validStateKey } from './setup-wizard.mjs';

test('setup readiness is isolated and never exposes private values', async () => {
  const status = await setupStatus({
    database: async () => true,
    demo: async () => true,
    browser: async () => true,
    data: async () => true,
  });
  assert.equal(typeof status.ready, 'boolean');
  assert.equal(status.checks.length, 6);
  assert(status.checks.every((check) => typeof check.ok === 'boolean' && check.detail));
  assert.equal(typeof status.next, 'string');
  for (const value of [process.env.PACK_DB_PASSWORD, process.env.PACK_AUTH_STATE_KEY])
    if (value) assert(!JSON.stringify(status).includes(value));
});

test('state keys follow the runner 32-byte hex or base64 contract', () => {
  assert(validStateKey('a'.repeat(64)));
  assert(validStateKey(Buffer.alloc(32).toString('base64')));
  assert.equal(validStateKey('a'.repeat(63)), false);
  assert.equal(validStateKey(Buffer.alloc(31).toString('base64')), false);
});

test('failed permissions, missing browser and offline services block guided testing with actionable guidance', async () => {
  const unavailable = async () => false;
  const status = await setupStatus({
    database: unavailable,
    browser: unavailable,
    data: unavailable,
    demo: unavailable,
  });
  assert(!status.ready);
  for (const id of ['data', 'browser', 'demo', 'database']) {
    const check = status.checks.find((item) => item.id === id);
    assert(!check.ok && check.fix);
  }
});
