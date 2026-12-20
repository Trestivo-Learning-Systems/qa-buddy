import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { processOne } from './support/worker.mjs';
import { reserveIssue } from './support/coordination.mjs';
import { failedTests } from './support/test-gate.mjs';
import { task, sessionArgs } from './support/codex-session.mjs';
import { inspect } from './support/codex-review.mjs';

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
    save: async () => {},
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
test('escalated Astra sessions retain the same model with high reasoning and a supervised review prompt', () => {
  const args = sessionArgs({ directory: '/tmp/session', review: true, reasoning: 'high' });
  assert.ok(args.includes('gpt-6.3-astra'));
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.match(
    task({ id: randomUUID(), title: 'x', description: 'y', version: '0.2.0-beta.1' }, true, {}, true, true),
    /consolidate all substantiated remaining blockers/,
  );
});
test('inspection excludes expected Windows build output but keeps source edits', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'inspect-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  await writeFile(join(root, 'source.mjs'), 'before\\n');
  git('add', 'source.mjs');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  await writeFile(join(root, 'source.mjs'), 'after\\n');
  await (
    await import('node:fs/promises')
  ).mkdir(join(root, 'infra/windows/agent/bin/Release'), { recursive: true });
  await writeFile(join(root, 'infra/windows/agent/bin/Release/agent.dll'), 'generated');
  assert.deepEqual(await inspect(root, base), ['source.mjs']);
  await assert.rejects((await import('node:fs/promises')).stat(join(root, 'infra/windows/agent/bin')), {
    code: 'ENOENT',
  });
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
test('review continues past three attempts and publishes once after approval', async (t) => {
  const { run, services, calls } = await fixture(t);
  let authors = 0;
  services.session = async ({ review, feedback }) => {
    if (review)
      return authors === 6
        ? { decision: 'approved' }
        : { decision: 'needs-review', summary: 'Finding ' + authors };
    if (authors) assert.equal(feedback.reviewFindings, 'Finding ' + authors);
    if (authors > 1) assert.equal(feedback.recentFindings.at(-1).reviewFindings, 'Finding ' + (authors - 1));
    authors++;
    return { decision: 'candidate' };
  };
  assert.equal((await run()).status, 'ready');
  assert.equal(authors, 6);
  assert.deepEqual(calls, [...Array(6).fill('test'), 'publish', 'ready']);
});
test('repeated review findings escalate author and reviewer reasoning without changing the model', async (t) => {
  const { run, services } = await fixture(t);
  let authors = 0;
  const calls = [];
  services.session = async (args) => {
    calls.push(args);
    if (args.review)
      return authors === 10
        ? { decision: 'approved', summary: 'verified' }
        : { decision: 'needs-review', summary: 'Finding ' + authors };
    authors++;
    return { decision: 'candidate', summary: 'changed' };
  };
  assert.equal((await run()).status, 'ready');
  const escalated = calls.filter((call) => call.reasoning === 'high');
  assert.equal(authors, 10);
  assert.ok(escalated.length >= 2);
  assert.ok(escalated.every((call) => call.supervisor));
  const supervisor = escalated.find((call) => call.review);
  assert.equal(supervisor.feedback.repeatReview, true);
  assert.equal(supervisor.feedback.latestFinding.reviewFindings, 'Finding 9');
});
test('inspection failure stores a safe diagnostic instead of the raw error', async (t) => {
  const { run, services, inbox, report } = await fixture(t);
  services.check = async () => {
    throw Error('Unsafe candidate. /secret/token');
  };
  assert.equal((await run()).status, 'needs-review');
  const audit = JSON.parse(await readFile(join(inbox, report.id + '.codex.json')));
  assert.equal(audit.failure, 'Workflow operation did not complete.');
  assert.equal(audit.stage, 'inspection-failed');
});

for (const scenario of [
  'same base',
  'unrelated push',
  'overlap',
  'review timeout',
  'correction timeout',
  'whitespace checkpoint',
]) {
  test(
    'checkpoint recovery verifies a clean unstaged candidate before publishing once: ' + scenario,
    async (t) => {
      const { run, services, calls, inbox, report } = await fixture(t);
      const git = (cwd, ...args) =>
        execFileSync('git', args, {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
            GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
          },
        }).trim();
      let last,
        late = false;
      services.now = () => Date.now() + (late ? 26 * 60000 : 0);
      services.clone = async (root, cwd) => {
        git(root, 'init', '-q', '-b', 'main', cwd);
        await writeFile(join(cwd, 'file.js'), 'before\n');
        git(cwd, 'add', 'file.js');
        git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base');
        if (last && ['unrelated push', 'overlap'].includes(scenario)) {
          const path = scenario === 'overlap' ? 'file.js' : 'other.js';
          await writeFile(join(cwd, path), 'upstream\n');
          git(cwd, 'add', path);
          git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'upstream');
        }
        return git(cwd, 'rev-parse', 'HEAD');
      };
      delete services.check;
      delete services.save;
      let gates = 0;
      services.verify = async ({ cwd }) => {
        assert.equal(git(cwd, 'diff', '--cached', '--name-only'), '');
        assert.equal(git(cwd, 'ls-files', '--others'), 'file.test.mjs');
        gates++;
        return { ok: true, files: ['file.js', 'file.test.mjs'] };
      };
      const interrupted = () => {
        throw Object.assign(Error('timeout'), { retryReview: true });
      };
      services.session = async ({ review, feedback, cwd }) => {
        if (review) {
          if (cwd !== last) return { decision: 'approved' };
          if (scenario === 'review timeout') interrupted();
          if (scenario === 'whitespace checkpoint') await writeFile(join(cwd, 'file.js'), 'edit \n');
          late = scenario !== 'correction timeout';
          return { decision: 'needs-review', summary: 'Check missing branch' };
        }
        if (!last) {
          last = cwd;
          await writeFile(join(cwd, 'file.js'), 'edit\n');
          await writeFile(join(cwd, 'file.test.mjs'), 'test\n');
        } else if (scenario === 'correction timeout' && cwd === last) {
          await writeFile(join(cwd, 'file.js'), 'incomplete');
          interrupted();
        } else if (scenario === 'overlap') {
          assert.equal(feedback, undefined);
          assert.equal(await readFile(join(cwd, 'file.js'), 'utf8'), 'upstream\n');
          await assert.rejects(stat(join(cwd, 'file.test.mjs')), { code: 'ENOENT' });
          await writeFile(join(cwd, 'file.js'), 'new fix\n');
          await writeFile(join(cwd, 'file.test.mjs'), 'new test\n');
        } else {
          assert.notEqual(cwd, last);
          if (scenario === 'review timeout') assert.ok(feedback.interrupted);
          else assert.equal(feedback.reviewFindings, 'Check missing branch');
          if (scenario === 'whitespace checkpoint') {
            assert.equal(
              feedback.inspectionFailure,
              'Repair whitespace or merge-marker errors before verification.',
            );
            await writeFile(join(cwd, 'file.js'), 'edit\n');
          }
          if (scenario === 'unrelated push') assert.equal(feedback.baseChanged, true);
          assert.equal(await readFile(join(cwd, 'file.js'), 'utf8'), 'edit\n');
          assert.equal(await readFile(join(cwd, 'file.test.mjs'), 'utf8'), 'test\n');
        }
        return { decision: 'candidate' };
      };
      assert.equal((await run()).deferred, true);
      const saved = join(inbox, report.id + '.pending.json');
      assert.equal((await stat(saved)).mode & 0o777, 0o600);
      assert.deepEqual(calls, []);
      late = false;
      report.lease = randomUUID();
      assert.equal((await run()).status, 'ready');
      assert.deepEqual(calls, ['publish', 'ready']);
      assert.equal(gates, 2);
      await assert.rejects(stat(saved), { code: 'ENOENT' });
    },
  );
}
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

test('formatting errors at inspection return to author and unsafe entries stay blocked', async (t) => {
  const { services, run, calls } = await fixture(t);
  const check = services.check;
  let attempts = 0;
  services.check = async () => {
    if (!attempts++) throw Object.assign(Error('format'), { recoverableInspection: true });
    return check();
  };
  assert.equal((await run()).status, 'ready');
  assert.deepEqual(calls, ['author', 'author', 'test', 'audit', 'publish', 'ready']);
  const second = await fixture(t);
  second.services.check = async () => {
    throw Error('Unsafe candidate entry.');
  };
  assert.equal((await second.run()).status, 'needs-review');
  assert.deepEqual(second.calls, ['author', 'needs-review']);
});

test(
  'inspection never follows a redirected Windows build directory',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { mkdir, symlink } = await import('node:fs/promises');
    const root = await mkdtemp(join(tmpdir(), 'build-link-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = join(root, 'repo');
    await mkdir(join(cwd, 'infra/windows'), { recursive: true });
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    );
    await mkdir(join(root, 'bin'));
    await writeFile(join(root, 'bin/keep'), 'kept');
    await symlink(root, join(cwd, 'infra/windows/agent'));
    await assert.rejects(inspect(cwd, git('rev-parse', 'HEAD')), /Unsafe candidate entry/);
    assert.equal(await readFile(join(root, 'bin/keep'), 'utf8'), 'kept');
  },
);

test('supervisor never receives author instructions', () => {
  const prompt = task({ id: randomUUID() }, true, { latestFinding: 'check' }, true, true);
  assert.match(prompt, /escalated review/);
  assert.doesNotMatch(prompt, /Correct the previous attempt|Return candidate/);
});
