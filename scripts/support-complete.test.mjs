import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { processOne } from './support/worker.mjs';
import { complete } from './support/complete.mjs';
import { issueFingerprint, reserveIssue, withIssueLock } from './support/coordination.mjs';

const commit = 'a'.repeat(40);
const version = '0.2.0-beta.99';
const url = 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v' + version;

function verifiedRun(id, { trailer = true, tagCommit = commit } = {}) {
  return (_command, args) => {
    if (args[0] === 'release')
      return JSON.stringify({
        url,
        isDraft: false,
        targetCommitish: commit,
        assets: [{ name: 'qa-buddy-' + commit + '.zip', digest: 'sha256:' + 'b'.repeat(64) }],
      });
    if (args.at(-1).includes('/git/ref/tags/'))
      return JSON.stringify({ object: { type: 'commit', sha: tagCommit } });
    if (args.at(-1).includes('/git/commits/'))
      return JSON.stringify({
        message: trailer ? 'Resolve report\n\nQA-Buddy-Issue: ' + id + '\n' : 'Resolve report',
      });
    throw Error('Unexpected GitHub request.');
  };
}

async function fixture(t) {
  const inbox = await mkdtemp(join(tmpdir(), 'qa-buddy-complete-'));
  t.after(() => rm(inbox, { recursive: true, force: true }));
  const id = randomUUID();
  const report = { id, title: 'Synthetic report', description: 'Synthetic details', version };
  await writeFile(join(inbox, id + '.json'), JSON.stringify(report));
  return {
    id,
    inbox,
    report,
    env: {
      QA_BUDDY_SUPPORT_INBOX: inbox,
      QA_BUDDY_SUPPORT_URL: 'https://example.test/',
      QA_BUDDY_REVIEW_TOKEN: 'x'.repeat(24),
    },
  };
}

test('stage records a verified release for the next listener claim without touching the relay', async (t) => {
  const { id, inbox, report, env } = await fixture(t);
  await reserveIssue({ report, inbox, minutes: 2 });
  let fetches = 0;
  const result = await complete({
    id,
    version,
    stage: true,
    env,
    run: verifiedRun(id),
    fetcher: async () => {
      fetches++;
      return { ok: true };
    },
  });
  assert.deepEqual(result, { staged: true });
  assert.equal(fetches, 0);
  assert.deepEqual(JSON.parse(await readFile(join(inbox, id + '.review.json'), 'utf8')), {
    status: 'ready',
    release: { version, url },
  });
  const state = JSON.parse(
    await readFile(join(inbox, '.coordination', issueFingerprint(report) + '.json'), 'utf8'),
  );
  assert.equal(state.reportId, id);
  assert.equal(state.status, 'ready');
  const duplicate = await withIssueLock({ report, inbox }, async () => {
    throw Error('The ready result should be reused.');
  });
  assert.equal(duplicate.duplicate, true);
});

test('stage requires a current manual reservation and an exact issue-tagged release', async (t) => {
  const { id, inbox, report, env } = await fixture(t);
  await assert.rejects(
    complete({ id, version, stage: true, env, run: verifiedRun(id) }),
    /manual reservation/,
  );
  await reserveIssue({ report, inbox, minutes: 2 });
  await assert.rejects(
    complete({ id, version, stage: true, env, run: verifiedRun(id, { trailer: false }) }),
    /not authorized/,
  );
  await assert.rejects(
    complete({ id, version, stage: true, env, run: verifiedRun(id, { tagCommit: 'c'.repeat(40) }) }),
    /tag does not point/,
  );
  await assert.rejects(readFile(join(inbox, id + '.review.json'), 'utf8'), { code: 'ENOENT' });
});

test('legacy completion reconciles only a held local receipt after the relay accepts it', async (t) => {
  const { id, inbox, report, env } = await fixture(t);
  await writeFile(
    join(inbox, id + '.review.json'),
    JSON.stringify({ status: 'needs-review', reason: 'held' }),
  );
  const calls = [];
  const result = await complete({
    id,
    version,
    env,
    run: verifiedRun(id),
    fetcher: async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true, status: 200 };
    },
  });
  assert.deepEqual(result, { completed: true });
  assert.deepEqual(calls, [{ id, status: 'ready', release: { version, url } }]);
  assert.equal(JSON.parse(await readFile(join(inbox, id + '.review.json'), 'utf8')).status, 'ready');
});

test('a staged ready result retries only delivery after a relay failure', async (t) => {
  const { id, inbox, report, env } = await fixture(t);
  await reserveIssue({ report, inbox, minutes: 2 });
  await complete({ id, version, stage: true, env, run: verifiedRun(id) });
  const attempts = [];
  const poll = (lease) =>
    processOne({ ...env, QA_BUDDY_SUPPORT_CODEX: '1' }, async (_origin, path, _token, body) => {
      if (path === '/claim') return { report: { ...report, lease } };
      assert.equal(path, '/resolve');
      attempts.push(body);
      if (attempts.length === 1) throw Error('offline');
      return { ok: true };
    });
  const first = randomUUID(),
    second = randomUUID();
  const ack = join(inbox, id + '.delivery.json');
  await assert.rejects(poll(first), /offline/);
  await assert.rejects(readFile(ack), { code: 'ENOENT' });
  assert.equal((await poll(second)).recovered, true);
  assert.deepEqual(
    attempts,
    [first, second].map((lease) => ({ id, lease, status: 'ready', release: { version, url } })),
  );
  const delivered = JSON.parse(await readFile(ack, 'utf8'));
  assert.equal(delivered.version, version);
  assert.equal(delivered.status, 'ready');
  assert.ok(Date.parse(delivered.acceptedAt));
  assert.ok(!JSON.stringify(delivered).includes(second));
});

test(
  'support commands never silently succeed through a symlinked directory',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { inbox } = await fixture(t);
    const path = join(inbox, 'commands');
    await symlink(fileURLToPath(new URL('./support/', import.meta.url)), path, 'dir');
    for (const file of ['coordination', 'complete', 'worker']) {
      // No credentials and no arguments. Every entry point should reject the invocation.
      const result = spawnSync(process.execPath, [join(path, file + '.mjs')], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
      });
      assert.equal(result.status, 2, file + ' never ran');
      assert.match(result.stderr, /required|failed/i);
    }
  },
);

for (const conflict of [false, true])
  test('manually staged resolution uses an unexpired private lease, conflict=' + conflict, async (t) => {
    const { id, inbox, env, report } = await fixture(t);
    env.QA_BUDDY_SUPPORT_CODEX = '1';
    const lease = randomUUID();
    await reserveIssue({ report, inbox, minutes: 2 });
    const paused = await processOne(env, async () => ({ report: { ...report, lease } }));
    assert.equal(paused.deferred, true);
    const path = join(inbox, '.coordination', 'leases', id + '.json');
    const { stat } = await import('node:fs/promises');
    assert.equal((await stat(path)).mode & 0o077, 0);
    assert.ok(!(await readFile(path, 'utf8')).includes(env.QA_BUDDY_REVIEW_TOKEN));
    await complete({ id, version, stage: true, env, run: verifiedRun(id) });
    let sent = 0;
    const result = await processOne(env, async (_origin, route, token, body) => {
      if (route === '/claim' && conflict) return { report: null };
      assert.equal(route, '/resolve');
      assert.deepEqual(body, { id, lease, status: 'ready', release: { version, url } });
      sent++;
      if (conflict) throw Object.assign(Error('expired'), { status: 409 });
    });
    assert.equal(sent, 1);
    assert.equal(result.claimed, !conflict);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
    const ack = readFile(join(inbox, id + '.delivery.json'), 'utf8');
    if (conflict) await assert.rejects(ack, { code: 'ENOENT' });
    else assert.equal(JSON.parse(await ack).version, version);
  });
