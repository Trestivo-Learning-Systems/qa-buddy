import test from 'node:test';
import assert from 'node:assert/strict';
import { teamOrigin, chooseServer } from './team-client.mjs';

test('the dashboard client and runner only accept exact HTTPS origins', () => {
  assert.equal(teamOrigin('https://qa.example.org:8443/'), 'https://qa.example.org:8443');
  assert.equal(teamOrigin('https://[::1]:8443'), 'https://[::1]:8443');
  for (const value of [
    'file:///tmp',
    'http://localhost',
    'https://admin:pass@host',
    'https://example.org/path',
    'https://example.org/?data=x',
    'https://example.org/#fragment',
  ])
    assert.throws(() => teamOrigin(value));
});

test('the certificate exception defaults off and a blank runner address preserves tunnel mode', async () => {
  const questions = (...values) => ({ question: async () => values.shift() });
  assert.deepEqual(await chooseServer(questions(''), true), {});
  for (const runner of [true, false]) {
    for (const answer of ['', 'n', 'false'])
      assert.deepEqual(await chooseServer(questions('https://qa.example.org', answer), runner), {
        origin: 'https://qa.example.org',
      });
  }
});
