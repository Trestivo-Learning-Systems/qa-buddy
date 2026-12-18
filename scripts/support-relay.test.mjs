import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRelay, memoryStore, digest } from '../infra/support/relay.mjs';

test('review claims are exclusive, expire, and permit one reporter-specific completion', async () => {
  let clock = Date.now();
  const key = randomUUID(),
    review = randomUUID();
  const relay = createRelay({
    store: memoryStore(),
    clientHash: digest(key),
    reviewHash: digest(review),
    now: () => clock,
  });
  const send = (path, body = {}, token = review) =>
    relay({
      path,
      method: path.startsWith('/status') ? 'GET' : 'POST',
      body,
      authorization: 'Bearer ' + token,
    });
  const id = randomUUID(),
    owner = digest('one'),
    report = { id, owner, title: 'Sample', description: 'Sample description', version: '0.2.0-beta.4' };
  assert.equal((await send('/reports', report, key)).status, 201);
  assert.equal((await send('/reports', report, key)).status, 409);
  assert.equal((await send('/claim', {}, key)).status, 401);
  const claimed = (await Promise.all([send('/claim'), send('/claim')]))
    .map((r) => r.body.report)
    .filter(Boolean);
  assert.equal(claimed.length, 1);
  clock += 46 * 60000;
  const next = (await send('/claim')).body.report;
  assert.notEqual(next.lease, claimed[0].lease);
  assert.equal((await send('/resolve', { id, lease: claimed[0].lease, status: 'needs-review' })).status, 409);
  assert.equal((await send('/resolve', { id, lease: next.lease, status: 'needs-review' })).status, 200);
  const release = { version: '0.2.0-beta.5', url: 'https://example.org' };
  const done = { id, status: 'ready', release };
  assert.equal((await send('/complete', done)).status, 400);
  release.url = 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v' + release.version;
  assert.equal((await send('/complete', done, key)).status, 401);
  assert.equal((await send('/complete', done)).status, 200);
  assert.equal((await send('/complete', done)).status, 409);
  const list = async (hash) => (await send('/status?owner=' + hash, {}, key)).body.reports;
  assert.deepEqual(await list(digest('two')), []);
  assert.deepEqual((await list(owner))[0].release, release);
  clock += 31 * 86400000;
  assert.deepEqual(await list(owner), []);
});
