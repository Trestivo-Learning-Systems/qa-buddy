import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executePlan, learn, planSafety, settings, validatePlan } from './planner.mjs';
import { demo, pending, registerPairedRunner, supervise, unregisterPairedRunner } from './sessions.mjs';

test('switching to a web target cannot send reviewed mappings to a provider', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected provider call'); });
  const command = 'verified-exit lab @id:Panel within 3s row 2';
  for (const docs of [
    'as reader: ' + command, 'see Ready\n- as reader: ' + command, '1. as reader: edge: ' + command,
    JSON.stringify({ scenario: 'as reader: ' + command }), JSON.stringify({ step: command }),
    'The operator reviewed (' + command + ') yesterday.',
  ]) {
    await assert.rejects(learn({ target: demo, agent: 'Savant', mode: 'standard', source: 'docs', docs }),
      /Use the Local planner/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('exit review applies only to commands at step boundaries', () => {
  assert.deepEqual(planSafety('see verified-exit instructions | absent verified-exit banner'), []);
  for (const prefix of ['as reader: ', 'see Ready | ', 'see Ready\n  as reader: edge: '])
    assert.match(planSafety(prefix + 'verified-exit lab @id:Panel within 3s row 2').join(), /disposable/);
});

test('handwritten exits require fresh supervised consent before opening the runner', async t => {
  const { target } = registerPairedRunner({
    id: 'review-lab', kind: 'windows', endpoint: 'http://127.0.0.1:1/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
    connectionReady: () => false,
  });
  t.after(() => unregisterPairedRunner(target));
  const plan = {
    target, id: 'example', mode: 'standard', source: 'docs', agent: 'Local', profiles: ['reader'],
    script: 'as reader: verified-exit review-lab @id:Canvas within 5s row 3',
    reviewed: true, confirmed: true,
  };
  for (const execution of [undefined, 'visible', 'unattended']) {
    assert.throws(() => settings({ ...plan, execution }), /supervised/);
    assert.throws(() => validatePlan(plan.script, plan.mode, target, plan.profiles, execution), /supervised/);
    await assert.rejects(executePlan({ ...plan, execution }), /supervised/);
  }
  plan.execution = 'supervised';
  assert.equal(settings(plan).execution, 'supervised');
  await assert.rejects(executePlan({ ...plan, memory: {
    decide: async () => ({ policy: 'default', label: 'Proceed' }),
  } }), /individually/);
  const run = executePlan(plan);
  const { token, step } = pending();
  assert.match(step, /reader.*disposable.*Canvas.*row 3/);
  assert.throws(() => supervise({ token, approve: true, remember: true, note: 'repeat' }), /reusable/);
  supervise({ token, approve: false });
  await assert.rejects(run, error => error.stopped === true);
  assert.throws(() => supervise({ token, approve: true }), /no longer waiting/);
});

test('an observed exit with missing cleanup evidence stops the campaign without rewriting the assertion', async t => {
  const { target } = registerPairedRunner({
    id: 'exit-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  t.after(() => unregisterPairedRunner(target));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.pathname, '/session');
    const { op } = JSON.parse(init.body);
    calls.push(op);
    if (op === 'openExit') return Response.json({ id: 'lease', backend: 'uia3' });
    return Response.json(op === 'step' ? { exited: true } : {});
  });
  const plan = {
    target, id: 'example', mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: [1, 2].map(row => 'as reader: verified-exit exit-lab @id:Canvas within 5s row ' + row).join('\n'),
  };
  const { tests, scenarios, interruption } = await executePlan({
    ...plan,
    memory: {
      decide: async ({ scenario }) => {
        assert.equal(scenario, 0);
        return { policy: 'once', label: 'Proceed' };
      },
      observe: async ({ error }) => assert.match(error.message, /Cleanup unverified/),
    },
  });
  assert.equal(scenarios.length, 2);
  assert.equal(tests.length, 1);
  assert.equal(tests[0].steps[0].status, 'passed');
  assert.equal(tests[0].attempts[0].status, 'failed');
  assert.match(tests[0].error.message, /Exit observed.*Cleanup unverified/);
  assert.equal(interruption.unresolved, true);
  assert.deepEqual(calls, ['openExit', 'step', 'close']);
});

for (const failure of ['approval', 'observation', 'cleanup']) {
  test('exit logging failure preserves row evidence during ' + failure, async t => {
    const { target } = registerPairedRunner({
      id: 'log-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
      token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
    });
    t.after(() => unregisterPairedRunner(target));
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const { op } = JSON.parse(init.body);
      calls.push(op);
      if (op === 'openExit') return Response.json({ id: 'lease', backend: 'uia3' });
      if (op === 'step') return Response.json({ exited: true });
      return Response.json(failure === 'cleanup' && calls.length === 6 ? {} : { cleanup: 'closed' });
    });
    const { tests, interruption } = await executePlan({
      target, id: 'example', mode: 'standard', profiles: ['reader'], execution: 'supervised',
      script: [1, 2, 3].map(row => 'as reader: verified-exit log-lab @id:Canvas within 5s row ' + row).join('\n'),
      memory: {
        async decide({ scenario }) {
          if (scenario === 1 && failure === 'approval') throw Error('private diagnostic');
          return { policy: 'once', label: 'Proceed' };
        },
        async observe({ scenario }) {
          if (scenario === 1) throw Error('private diagnostic');
        },
      },
    });
    assert.equal(tests.length, failure === 'approval' ? 1 : 2);
    assert.deepEqual(calls, tests.flatMap(() => ['openExit', 'step', 'close']));
    assert.equal(tests[0].attempts[0].status, 'passed');
    assert.equal(tests.at(-1).steps[0].exitAssertionRan, true);
    assert.equal(tests.at(-1).steps[0].status, 'passed');
    assert.equal(tests.at(-1).attempts[0].status, failure === 'cleanup' ? 'failed' : 'passed');
    assert.match(interruption.message, /approval|observation/);
    assert.doesNotMatch(interruption.message, /private diagnostic/);
    if (failure === 'cleanup') {
      assert.equal(interruption.unresolved, true);
      assert.match(interruption.message, /protected session may still be open/);
      assert.match(tests[1].error.message, /Cleanup unverified/);
    }
  });
}

test('repeated sign-in pauses retain only completed rows from this campaign and round', async t => {
  const { target } = registerPairedRunner({
    id: 'resume-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  t.after(() => unregisterPairedRunner(target));
  const approvals = [], exits = [];
  let launches = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { op, step } = JSON.parse(init.body);
    if (op === 'openExit') {
      if ([2, 4].includes(++launches))
        return Response.json({ authRequired: true, exitCleanupConfirmed: true }, { status: 409 });
      return Response.json({ id: 'lease', backend: 'uia3' });
    }
    if (op === 'step') {
      exits.push(step);
      return Response.json({ exited: true });
    }
    return Response.json({ cleanup: 'closed' });
  });
  const steps = [3, 5, 8].map(row => 'verified-exit resume-lab @id:Canvas within 5s row ' + row);
  const plan = {
    target, id: 'example', round: 1, mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: steps.map(step => 'as reader: ' + step).join('\n'),
    memory: {
      decide: async ({ scenario }) => {
        approvals.push(scenario);
        return { policy: 'once', label: 'Proceed' };
      },
      observe: async () => {},
    },
  };
  let progress;
  for (const count of [1, 2]) {
    const { tests, interruption, progress: saved } = await executePlan(plan, progress);
    assert.equal(interruption.authRequired, true);
    assert.equal(tests.at(-1).steps[0].status, 'notRun');
    assert.equal(tests.length, count + 1);
    progress = JSON.parse(JSON.stringify(saved));
    assert.equal(progress.completed.length, count);
    await assert.rejects(executePlan(plan, { ...progress, registrationId: undefined }),
      { status: 409, message: /registration changed/ });
    await assert.rejects(executePlan({ ...plan, round: 2 }, progress), /Saved exit evidence/);
    await assert.rejects(executePlan({ ...plan, id: 'other' }, progress), /Saved exit evidence/);
    await assert.rejects(executePlan({ ...plan, script: plan.script.replace('row 3', 'row 1') }, progress),
      /Saved exit evidence/);
  }
  const result = await executePlan(plan, progress);
  assert.equal(result.interruption, undefined);
  assert.deepEqual(approvals, [0, 1, 1, 2, 2]);
  assert.deepEqual(exits, steps);
  assert.deepEqual(result.tests.map(test => test.title), steps);
});

test('a replacement runner cannot resume a paused exit with identical target and profile IDs', async t => {
  const pair = () => registerPairedRunner({
    id: 'pause-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  const { target } = pair();
  t.after(() => unregisterPairedRunner(target));
  let launches = 0;
  const requests = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { op } = JSON.parse(init.body);
    if (op === 'openExit') return ++launches === 1
      ? Response.json({ id: 'lease', backend: 'uia3' })
      : Response.json({ authRequired: true, exitCleanupConfirmed: true }, { status: 409 });
    return Response.json(op === 'step' ? { exited: true } : { cleanup: 'closed' });
  });
  const decide = t.mock.fn(async () => ({ policy: 'once', label: 'Proceed' }));
  const plan = {
    target, id: 'sample', round: 1, mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: [1, 2].map(row => 'as reader: verified-exit pause-lab @id:Canvas within 5s row ' + row).join('\n'),
    memory: { decide, observe: async () => {} },
  };
  const { progress, interruption } = await executePlan(plan);
  assert.equal(interruption.authRequired, true);
  assert.equal(progress.completed.length, 1);
  const calls = requests.mock.callCount();
  unregisterPairedRunner(target);
  assert.equal(pair().target, target);
  await assert.rejects(executePlan(plan, JSON.parse(JSON.stringify(progress))),
    { status: 409, message: /registration changed/ });
  assert.equal(decide.mock.callCount(), 2);
  assert.equal(requests.mock.callCount(), calls);
});

test('only explicit confirmation can make a failed protected sign-in resumable', async t => {
  const { target } = registerPairedRunner({
    id: 'cleanup-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  t.after(() => unregisterPairedRunner(target));
  let confirmation;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(JSON.parse(init.body).op);
    return Response.json({ authRequired: true, exitCleanupConfirmed: confirmation }, { status: 409 });
  });
  for (confirmation of [false, undefined, 'true', true]) {
    calls.length = 0;
    const { tests, interruption } = await executePlan({
      target, id: 'example', round: 1, mode: 'standard', profiles: ['reader'], execution: 'supervised',
      script: [1, 2].map(row => 'as reader: verified-exit cleanup-lab @id:Canvas within 5s row ' + row).join('\n'),
      memory: { decide: async () => ({ policy: 'once', label: 'Proceed' }), observe: async () => {} },
    });
    assert.deepEqual(calls, ['openExit']);
    assert.equal(tests.length, 1);
    assert.equal(tests[0].steps[0].status, 'notRun');
    assert.equal(interruption.authRequired, confirmation === true);
    assert.equal(interruption.unresolved, confirmation !== true);
  }
});

test('pending exit approval cannot transfer to a replacement with the same target and profile', async t => {
  const runner = {
    id: 'swap-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  };
  const { target } = registerPairedRunner(runner);
  t.after(() => unregisterPairedRunner(target));
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Unexpected runner request');
  });
  const run = executePlan({
    target, id: 'example', mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: 'as reader: verified-exit swap-lab @id:Canvas within 5s row 1',
  });
  const { token } = pending();
  unregisterPairedRunner(target);
  registerPairedRunner({ ...runner, token: 'replacement'.repeat(3) });
  supervise({ token, approve: true });
  await assert.rejects(run, { stopped: true, status: 409, message: /registration changed/ });
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(pending(), null);
});

test('replacement during a later campaign approval preserves completed rows and stops before launch', async t => {
  const runner = {
    id: 'swap-rows', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  };
  const { target } = registerPairedRunner(runner);
  t.after(() => unregisterPairedRunner(target));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { op } = JSON.parse(init.body);
    calls.push(op);
    if (op === 'openExit') return Response.json({ id: 'lease', backend: 'uia3' });
    return Response.json(op === 'step' ? { exited: true } : { cleanup: 'closed' });
  });
  const { tests, interruption } = await executePlan({
    target, id: 'example', mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: [1, 2].map(row => 'as reader: verified-exit swap-rows @id:Canvas within 5s row ' + row).join('\n'),
    memory: {
      decide: async ({ scenario }) => {
        if (scenario === 1) {
          unregisterPairedRunner(target);
          registerPairedRunner(runner);
        }
        return { policy: 'once', label: 'Proceed' };
      },
      observe: async () => {},
    },
  });
  assert.equal(interruption.stopped, true);
  assert.match(interruption.message, /registration changed/);
  assert.deepEqual(tests.map(test => test.attempts[0].status), ['passed']);
  assert.deepEqual(calls, ['openExit', 'step', 'close']);
});

test('local learning binds source links and row coverage to the retained exit plan', async t => {
  const { exitTrace } = await import('../runner/step-syntax.mjs');
  const { approveKnowledge, getKnowledge, learnSystem, shareKnowledge, verifyKnowledge } =
    await import('./knowledge.mjs');
  const { target } = registerPairedRunner({
    id: 'journal-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  t.after(() => {
    shareKnowledge(undefined);
    unregisterPairedRunner(target);
  });
  let journal = { versions: [], approved: null };
  shareKnowledge({
    async query(sql, params) {
      if (sql.startsWith('SELECT')) return { rows: [{ version: 1, journal: structuredClone(journal) }] };
      assert.match(sql, /^UPDATE learning_journals/);
      journal = structuredClone(params[1]);
      return { rowCount: 1 };
    },
  });
  const plan = 'as reader: verified-exit journal-lab @id:Surface within 4s row 3';
  const evidence = (count, rows = [3]) => rows.map(row => ({
    scenario: plan.replace('row 3', 'row ' + row), source: 'Lab/Start/Script.mts · row ' + row,
    sourceMap: [
      'Lab/Start/Script.mts:1 RunAction',
      ...exitTrace(i => 'Lab/View/Script.mts:' + (i + 1), count, 4),
      'Lab/View/Script.mts:7 ' + plan.replace('row 3', 'row ' + row),
    ],
  }));
  const input = {
    target, profiles: ['reader'], execution: 'supervised', mode: 'standard',
    source: 'docs', agent: 'Local', docs: plan, migration: evidence(6),
  };
  const { version } = await learnSystem(input);
  const expected = [{ ...evidence(6)[0], originalRows: null, importedRows: 6, approvedRows: 1, row: 3 }];
  assert.deepEqual(version.migration, expected);
  const changed = await learnSystem({ ...input, migration: evidence(7) });
  assert.notEqual(version.id, changed.version.id);
  const review = { ...input, version: version.id, plan };
  await assert.rejects(approveKnowledge({ ...review, migration: evidence(7) }), /Migration evidence/);
  await assert.rejects(approveKnowledge({ ...review, plan: plan.replace('row 3', 'row 2') }), /Migration evidence/);
  await approveKnowledge(review);
  const { approved, versions } = await getKnowledge({ target });
  assert.equal(versions.find(item => item.id === approved.version).approvedScript, plan);
  assert.deepEqual(approved.migration, expected);
  const campaign = { target, plan, knowledge: approved };
  await assert.rejects(verifyKnowledge(campaign), /Migration evidence/);
  await assert.rejects(verifyKnowledge({ ...campaign, migration: changed.version.migration }), /Migration evidence/);
  assert.deepEqual(await verifyKnowledge({ ...campaign, migration: expected }), approved);

  const migration = evidence(10, [1, 10]);
  const scenarios = migration.map(entry => entry.scenario);
  const batch = scenarios.join('\n');
  const draft = await learnSystem({ ...input, docs: batch, migration });
  const result = await approveKnowledge({ ...review, version: draft.version.id, plan: batch, migration });
  for (const record of [draft.version, result.approved, (await getKnowledge({ target })).approved]) {
    assert.deepEqual(record.requirements.map(item => item.requirement), scenarios);
    assert.deepEqual(record.requirements.map(item => item.checks.map(check => check.title)),
      scenarios.map(scenario => [scenario]));
    assert.equal(new Set(record.requirements.map(item => item.checks[0].id)).size, 2);
    assert.deepEqual(record.migration.map(item => [item.row, item.importedRows, item.approvedRows]),
      [[1, 10, 2], [10, 10, 2]]);
  }
});

test('local cancellation after approval during the final identity read prevents close dispatch', async t => {
  const { lookup } = await import('./sessions.mjs');
  const { JsonLineAgent } = await import('../runner/engine.mjs');
  const info = registerPairedRunner({
    id: 'cancel-lab', kind: 'windows', endpoint: 'http://127.0.0.1:4180/',
    token: 'synthetic'.repeat(4), profiles: [{ id: 'reader', method: 'existing' }],
  });
  t.after(() => unregisterPairedRunner(info.target));
  info.remote = false;
  Object.assign(lookup(info.target), {
    path: 'synthetic', agent: process.execPath,
    profiles: [{ ...info.profiles[0], verifyText: 'Test reader' }],
  });
  const controller = new AbortController();
  const calls = [];
  t.mock.method(JsonLineAgent.prototype, 'call', async ({ op }) => {
    calls.push(op);
    if (op === 'close') return { cleanup: 'closed' };
    if (op === 'identity' && calls.length === 3) controller.abort();
    return { matched: true, windowToken: '9', identityReason: 'matched', candidates: 1, partial: false };
  });
  const run = executePlan({
    target: info.target, id: 'local-stop', mode: 'standard', profiles: ['reader'], execution: 'supervised',
    script: 'as reader: verified-exit cancel-lab @id:Canvas within 5s row 1',
  }, undefined, controller.signal);
  supervise({ token: pending().token, approve: true });
  const { tests, interruption } = await run;
  assert.deepEqual(calls, ['launchExit', 'identity', 'identity', 'close']);
  assert.equal(interruption.stopped, true);
  assert.equal(tests[0].steps[0].exitAssertionRan, false);
  assert.equal(tests[0].attempts[0].status, 'failed');
});
