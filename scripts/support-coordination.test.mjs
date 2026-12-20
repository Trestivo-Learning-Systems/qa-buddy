import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withIssueLock, issueFingerprint, releaseIssue, reserveIssue } from './support/coordination.mjs';

const report = (id, description = 'Synthetic broken result') => ({
  id,
  title: 'Synthetic issue',
  description,
});
const first = report('00000000-0000-4000-8000-000000000001');
const second = report('00000000-0000-4000-8000-000000000002');
const ready = {
  status: 'ready',
  release: {
    version: '0.2.0-beta.5',
    url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.5',
  },
};

test('one matching review runs and duplicate reports link to its verified release', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-coordination-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  let runs = 0;
  let acquired;
  const acquiredLock = new Promise((resolve) => (acquired = resolve));
  const primary = withIssueLock({ report: first, inbox }, async () => {
    runs++;
    acquired();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return ready;
  });
  await acquiredLock;
  const waiting = await withIssueLock({ report: second, inbox }, async () => {
    runs++;
    return ready;
  });
  assert.deepEqual(waiting, { deferred: true, reason: 'A matching QA review is already active.' });
  assert.equal((await primary).primary, true);
  const duplicate = await withIssueLock({ report: second, inbox }, async () => {
    runs++;
    return ready;
  });
  assert.equal(runs, 1);
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(duplicate.release, ready.release);
});

test('stale work is reclaimed but an opt-in matching marker defers it', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-coordination-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  const key = issueFingerprint(first);
  const root = join(inbox, '.coordination');
  await mkdir(join(root, 'active'), { recursive: true });
  await writeFile(
    join(root, key + '.json'),
    JSON.stringify({ fingerprint: key, startedAt: 1, reportId: first.id }),
  );
  await writeFile(
    join(root, 'active', key + '.json'),
    JSON.stringify({ fingerprint: key, until: 3_700_000 }),
  );
  assert.equal(
    (await withIssueLock({ report: first, inbox, now: () => 3_600_002 }, async () => ready)).deferred,
    true,
  );
  await writeFile(join(root, 'active', key + '.json'), JSON.stringify({ fingerprint: key, until: 1 }));
  const reclaimed = await withIssueLock({ report: first, inbox, now: () => 3_600_002 }, async () => ({
    status: 'needs-review',
    reason: 'No verified repair.',
  }));
  assert.equal(reclaimed.primary, true);
  assert.equal(reclaimed.status, 'needs-review');
});

test('metadata contains only identifiers, fingerprints, state and release evidence', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-coordination-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  const privateReport = report(first.id, 'Patient Jane Doe said this UI fails');
  await withIssueLock({ report: privateReport, inbox }, async () => ({
    status: 'needs-review',
    reason: 'Human review required.',
  }));
  const { readFile, readdir } = await import('node:fs/promises');
  const file = join(
    inbox,
    '.coordination',
    (await readdir(join(inbox, '.coordination'))).find((name) => name.endsWith('.json')),
  );
  const contents = await readFile(file, 'utf8');
  assert.doesNotMatch(contents, /Jane|Patient|description|title/);
});

test('manual reservations defer before a worker claims and release cleanly', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-coordination-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  const reservation = await reserveIssue({ report: first, inbox, now: () => 1_000, minutes: 2 });
  assert.equal(reservation.until, 121_000);
  assert.equal(
    (await withIssueLock({ report: first, inbox, now: () => 2_000 }, async () => ready)).deferred,
    true,
  );
  assert.equal(await releaseIssue({ report: first, inbox }), true);
  assert.equal(await releaseIssue({ report: first, inbox }), false);
  assert.equal(
    (await withIssueLock({ report: first, inbox, now: () => 2_000 }, async () => ready)).primary,
    true,
  );
});

test('same wording on a new build or new capture is a separate review', () => {
  const revised = { ...first, version: '0.2.0-beta.6' };
  const captured = { ...first, capture: 'data:image/png;base64,iVBORw0KGgo=' };
  assert.notEqual(issueFingerprint(first), issueFingerprint(revised));
  assert.notEqual(issueFingerprint(first), issueFingerprint(captured));
});

test('manual work cannot reserve a running automated review', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-coordination-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  await withIssueLock({ report: first, inbox }, async () => {
    await assert.rejects(reserveIssue({ report: first, inbox }), /already active/);
    return ready;
  });
});

test('overlapping work yields only to an earlier active source change', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'support-sequence-'));
  t.after(async () => (await import('node:fs/promises')).rm(inbox, { recursive: true, force: true }));
  const { earlierCandidate } = await import('./support/coordination.mjs');
  const now = Date.now(),
    files = ['apps/api/a.mjs', 'docs/usage.md', 'apps/api/a.test.mjs'];
  const save = (id, value) => writeFile(join(inbox, id + '.json'), JSON.stringify(value));
  const wait = (report, changed = files, age = 0) =>
    earlierCandidate({ inbox, report, files: changed, now: () => now + age });
  for (const [i, { id }] of [first, second].entries()) {
    await save(id, { id, receivedAt: new Date(now - 100 + i).toISOString() });
    await save(id + '.pending', {});
    await save(id + '.codex', { id, files, updated: new Date(now).toISOString() });
  }
  assert.equal(await wait(first), false);
  assert.equal(await wait(second), true);
  assert.equal(await wait(second, ['apps/api/other.mjs', ...files.slice(1)]), false);
  assert.equal(await wait(second, files, 91 * 60_000), false);
  await save(first.id + '.review', { status: 'needs-review' });
  assert.equal(await wait(second), false);
});
