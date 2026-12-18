import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { processOne } from './support/worker.mjs';
import { reserveIssue } from './support/coordination.mjs';
import { failedTests } from './support/test-gate.mjs';
import { task, sessionArgs } from './support/codex-session.mjs';

async function fixture(t) {
  const inbox = await mkdtemp(join(tmpdir(), 'codex-review-'));
  t.after(() => rm(inbox, { recursive: true, force: true }));
  const report = {
    id: randomUUID(),
    lease: randomUUID(),
    version: '0.2.0-beta.5',
    title: 'Export results',
    description: 'Add an export option.',
  };
  const env = {
    QA_BUDDY_SUPPORT_CODEX: '1',
    QA_BUDDY_SUPPORT_URL: 'https://example.org',
    QA_BUDDY_REVIEW_TOKEN: randomUUID(),
    QA_BUDDY_SUPPORT_INBOX: inbox,
    QA_BUDDY_SUPPORT_AUTOFIX: '1',
    QA_BUDDY_SUPPORT_PUBLISH: '1',
  };
  const calls = [];
  const files = ['apps/api/export.mjs', 'apps/api/export.test.mjs'];
  const services = {
    clone: async () => 'a'.repeat(40),
    session: async ({ review }) => {
      calls.push(review ? 'audit' : 'author');
      return { decision: review ? 'approved' : 'candidate' };
    },
    check: async () => files,
    verify: async () => {
      calls.push('test');
      return { ok: true, files };
    },
    publish: async () => {
      calls.push('publish');
      return {
        version: '0.2.0-beta.6',
        url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.6',
        commit: 'b'.repeat(40),
      };
    },
  };
  const run = () =>
    processOne(
      env,
      async (origin, path, token, body) => {
        if (path === '/claim') return { report };
        calls.push(body.status);
      },
      services,
    );
  return { inbox, env, report, calls, services, run };
}
test('new functionality gets an isolated author, review, tests and publication before notification', async (t) => {
  const { run, calls, report, inbox } = await fixture(t);
  await run();
  assert.deepEqual(calls, ['author', 'test', 'audit', 'publish', 'ready']);
  assert.equal(JSON.parse(await readFile(join(inbox, report.id + '.codex.json'))).stage, 'published');
  await run();
  report.id = randomUUID();
  await run();
  assert.deepEqual(calls.slice(5), ['ready', 'ready']);
});
test('manual reservations prevent launching a Codex session or resolving the lease', async (t) => {
  const { run, calls, report, inbox } = await fixture(t);
  await reserveIssue({ report, inbox });
  assert.equal((await run()).deferred, true);
  assert.deepEqual(calls, []);
});
for (const stage of ['audit', 'test', 'switch', 'model']) {
  test('does not publish or report ready on a failed ' + stage, async (t) => {
    const { run, calls, env, services } = await fixture(t);
    if (stage === 'audit')
      services.session = async ({ review }) => ({ decision: review ? 'needs-review' : 'candidate' });
    if (stage === 'test') services.verify = async () => ({ ok: false });
    if (stage === 'switch') env.QA_BUDDY_SUPPORT_PUBLISH = '0';
    if (stage === 'model')
      services.session = async () => {
        throw Error('unavailable');
      };
    assert.equal((await run()).status, 'needs-review');
    assert.ok(!calls.includes('publish'));
  });
}
test('Astra session has a bounded agent pool and networkless shell', () => {
  const args = sessionArgs({ directory: '/tmp/session' });
  for (const value of [
    'gpt-6.3-astra',
    'agents.max_concurrent_threads_per_session=3',
    'agents.max_depth=1',
    'model_reasoning_effort="medium"',
    'permissions.issue.network.enabled=false',
  ])
    assert.ok(args.includes(value));
});

test('test and review feedback are corrected in place with fresh verification before one publication', async (t) => {
  const { run, services, calls, inbox, report } = await fixture(t);
  let tests = 0,
    reviews = 0;
  const sessions = [];
  const verify = services.verify;
  services.verify = async (args) => {
    if (++tests === 1) return { ok: false, failures: ['apps/dashboard/uft.test.mjs:10:1'] };
    return verify(args);
  };
  services.session = async (args) => {
    sessions.push(args);
    if (!args.review) return { decision: 'candidate' };
    assert.equal(args.testsPassed, true);
    return ++reviews === 1
      ? { decision: 'needs-review', summary: 'Reset aliases on folder change' }
      : { decision: 'approved' };
  };
  assert.equal((await run()).status, 'ready');
  assert.equal(new Set(sessions.map((s) => s.cwd)).size, 1);
  assert.equal(new Set(sessions.map((s) => s.directory)).size, 5);
  assert.deepEqual(sessions[1].feedback.failedTests, ['apps/dashboard/uft.test.mjs:10:1']);
  assert.match(task(report, false, sessions[3].feedback), /Reset aliases on folder change/);
  assert.equal(tests, 3);
  assert.deepEqual(calls, ['test', 'test', 'publish', 'ready']);
  const audit = JSON.parse(await readFile(join(inbox, report.id + '.codex.json')));
  assert.equal(audit.attempts.length, 3);
  assert.equal(audit.attempts[1].reviewer.decision, 'needs-review');
});
test('persistent rejection stops after two corrections without publishing', async (t) => {
  const { run, services, calls } = await fixture(t);
  let authors = 0;
  services.session = async ({ review }) => {
    if (review) return { decision: 'needs-review', summary: 'Unresolved ambiguity' };
    authors++;
    return { decision: 'candidate' };
  };
  assert.equal((await run()).status, 'needs-review');
  assert.equal(authors, 3);
  assert.deepEqual(calls, ['test', 'test', 'test', 'needs-review']);
});
test('Docker outages do not cause edits or publish an unverified candidate', async (t) => {
  const { run, services, calls } = await fixture(t);
  services.verify = async () => {
    throw Error('Docker unavailable');
  };
  assert.equal((await run()).status, 'needs-review');
  assert.deepEqual(calls, ['author', 'needs-review']);
});
test('test failure feedback only includes bounded source locations', () => {
  const error = {
    code: 1,
    stdout:
      "not ok 2 - sensitive data\n  ---\n  location: '/work/app/apps/dashboard/uft.test.mjs:23:1'\n  error: sensitive\n",
  };
  assert.deepEqual(failedTests(error), ['apps/dashboard/uft.test.mjs:23:1']);
  assert.deepEqual(failedTests({ ...error, code: 125 }), []);
  assert.deepEqual(failedTests({ ...error, killed: true }), []);
});
