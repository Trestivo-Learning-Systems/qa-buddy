// Synthetic end-to-end contract check. It never calls JCA, GitHub, or a runner.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { supportService } from '../apps/api/support.mjs';
import { processOne } from './support/worker.mjs';
import { createRelay, memoryStore } from '../infra/support/relay.mjs';

const clientToken = 'client-' + 'a'.repeat(32);
const reviewerToken = 'reviewer-' + 'b'.repeat(32);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const relay = createRelay({
  store: memoryStore(),
  clientHash: hash(clientToken),
  reviewHash: hash(reviewerToken),
  now: () => new Date('2026-12-18T20:00:00.000Z'),
});
async function clientFetch(url, options = {}) {
  const address = new URL(url);
  const path = address.pathname.replace(/^\/api\/qa-buddy(?=\/|$)/, '') + address.search;
  const result = await relay({
    method: options.method || 'GET',
    path,
    authorization: options.headers?.authorization,
    body: options.body ? JSON.parse(options.body) : {},
  });
  return new Response(result.body == null ? null : JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json' },
  });
}
async function reviewerFetch(_, path, token, body) {
  const result = await relay({ method: 'POST', path, authorization: 'Bearer ' + token, body });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
const service = supportService(
  {
    QA_BUDDY_SUPPORT_URL: 'https://support.example.test/api/qa-buddy',
    QA_BUDDY_SUPPORT_TOKEN: clientToken,
    PACK_AUTH_STATE_KEY: 'state-' + 'c'.repeat(32),
    QA_BUDDY_VERSION: '0.2.0-beta.4',
  },
  clientFetch,
);
const member = { name: 'person', role: 'tester' };
const submitted = await service.create(member, {
  title: 'Search result is stale',
  description: 'Synthetic diagnostic only. Search result did not refresh.',
  capture: 'data:image/png;base64,iVBORw0KGgo=',
});
const received = await service.get(member);
assert.deepEqual(
  received.reports.map(({ id, status }) => ({ id, status })),
  [{ id: submitted.id, status: 'queued' }],
);
assert.equal(JSON.stringify(received).includes('iVBOR'), false, 'captures stay out of status responses');
const inbox = await mkdtemp(join(tmpdir(), 'qa-buddy-support-'));
try {
  const review = await processOne(
    {
      QA_BUDDY_SUPPORT_URL: 'https://support.example.test/api/qa-buddy',
      QA_BUDDY_REVIEW_TOKEN: reviewerToken,
      QA_BUDDY_SUPPORT_INBOX: inbox,
    },
    reviewerFetch,
  );
  assert.deepEqual(
    { claimed: review.claimed, id: review.id, status: review.status },
    { claimed: true, id: submitted.id, status: 'needs-review' },
  );
  const duplicate = await relay({
    method: 'POST',
    path: '/claim',
    authorization: 'Bearer ' + reviewerToken,
    body: {},
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.report, null, 'a report cannot be claimed twice');
  const forbidden = await relay({
    method: 'POST',
    path: '/claim',
    authorization: 'Bearer ' + clientToken,
    body: {},
  });
  assert.equal(forbidden.status, 401, 'reporting credentials cannot claim code changes');

  const readyReport = await service.create(member, {
    title: 'Release notification check',
    description: 'Synthetic data exercises the ready notification only.',
  });
  const readyClaim = await relay({
    method: 'POST',
    path: '/claim',
    authorization: 'Bearer ' + reviewerToken,
    body: {},
  });
  assert.equal(readyClaim.body.report.id, readyReport.id);
  const release = {
    version: '0.2.0-beta.5',
    url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.5',
  };
  const resolved = await relay({
    method: 'POST',
    path: '/resolve',
    authorization: 'Bearer ' + reviewerToken,
    body: { id: readyReport.id, lease: readyClaim.body.report.lease, status: 'ready', release },
  });
  assert.equal(resolved.status, 200);
  assert.deepEqual((await service.get({ ...member, device: 'other' })).reports, []);
  assert.deepEqual((await service.get({ ...member, name: 'different' })).reports, []);
  const notified = await service.get(member);
  assert.deepEqual(notified.reports.find((report) => report.id === readyReport.id).release, release);
} finally {
  await rm(inbox, { recursive: true, force: true });
}
console.log(
  'Support integration passed. Submitted, independently reviewed, and release-notified synthetic reports.',
);
