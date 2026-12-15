import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKey, isLocalHost, assertLocalEndpoint } from './config.mjs';

test('normalizeKey trims and rejects bad input', () => {
  assert.equal(normalizeKey('  sk-abc123\n'), 'sk-abc123');
  assert.throws(() => normalizeKey(''), /Empty/);
  assert.throws(() => normalizeKey('sk abc'), /whitespace/);
});

test('isLocalHost accepts loopback and private ranges only', () => {
  for (const host of ['localhost', '127.0.0.1', '::1', '10.1.2.3', '172.16.0.5', '192.168.1.10', 'runner.local']) {
    assert.equal(isLocalHost(host), true, host);
  }
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1']) {
    assert.equal(isLocalHost(host), false, host);
  }
});

test('assertLocalEndpoint blocks public hosts unless explicitly allowed', () => {
  assert.doesNotThrow(() => assertLocalEndpoint('http://127.0.0.1:8000/v1'));
  assert.doesNotThrow(() => assertLocalEndpoint('http://savant.internal.local:8000/v1'));
  assert.throws(() => assertLocalEndpoint('https://api.example.com/v1'), /not on the local network/);
  assert.doesNotThrow(() => assertLocalEndpoint('https://api.example.com/v1', { allowRemote: true }));
  assert.throws(() => assertLocalEndpoint('not a url'), /Invalid Savant base URL/);
});
