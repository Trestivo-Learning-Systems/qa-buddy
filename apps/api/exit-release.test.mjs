import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRelease, recordException, releaseSettings } from './release.mjs';

test('a final-row interruption overrides the failure allowance even with full coverage', () => {
  const item = {
    status: 'testing', round: 1, mode: 'standard', profiles: ['reader'],
    release: releaseSettings({ build: 'sample-1', environment: 'lab', gates: { maxFailures: 1 } }),
  };
  const scenarios = [{ profile: 'reader' }, { profile: 'reader' }];
  const tests = ['passed', 'failed'].map(status => ({
    project: 'standard · reader', attempts: [{ status }],
  }));
  assert.equal(evaluateRelease(item, tests, scenarios).state, 'ready');
  for (const interruption of [{ authRequired: true }, { unresolved: true }, { stopped: true }, Error()]) {
    const decision = evaluateRelease(item, tests, scenarios, interruption);
    assert.equal(decision.coverage[0].missing, 0);
    assert.equal(decision.failed, 1);
    assert.equal(decision.underlying, 'incomplete');
    assert.equal(decision.state, 'incomplete');
    assert.match(decision.reason, interruption.authRequired ? /Authentication/ : /interrupted/);
  }
  item.release.gates.maxFailures = 0;
  assert.equal(evaluateRelease(item, tests, scenarios, Error()).underlying, 'blocked');
});

test('an unexecuted exit leaves a coverage gap even when the launch failure is allowed', () => {
  const item = {
    status: 'testing', round: 1, mode: 'standard', profiles: ['reader'],
    release: releaseSettings({ build: 'sample-1', environment: 'lab', gates: { maxFailures: 1 } }),
  };
  const step = 'verified-exit lab @id:Canvas within 3s row 1';
  const scenarios = [{ profile: 'reader', steps: [step] }];
  const attempt = { project: 'standard · reader', attempts: [{ status: 'failed' }] };
  assert.equal(evaluateRelease(item, [attempt], scenarios).coverage[0].missing, 1);
  for (const exitAssertionRan of [undefined, false, 'true']) {
    const refused = { ...attempt, steps: [{ step, status: 'failed', exitAssertionRan }] };
    const result = evaluateRelease(item, [refused], scenarios);
    assert.equal(result.coverage[0].completed, 0);
    assert.equal(result.coverage[0].missing, 1);
    assert.equal(result.state, 'incomplete');
  }
  for (const status of ['notRun', 'failed', 'passed']) {
    const result = evaluateRelease(item, [{ ...attempt, steps: [{ step, status, exitAssertionRan: status === 'failed' }] }], scenarios);
    const [lane] = result.coverage;
    assert.equal(result.failed, 1);
    assert.equal(lane.executed, 1);
    assert.equal(lane.completed, status === 'notRun' ? 0 : 1);
    assert.equal(lane.missing, status === 'notRun' ? 1 : 0);
    if (status === 'notRun') assert.equal(result.state, 'incomplete');
  }
});

test('an earlier exception cannot clear an unresolved protected session', () => {
  const item = {
    status: 'testing', round: 1, mode: 'standard', profiles: ['reader'],
    release: { ...releaseSettings({ build: 'sample-1', environment: 'lab' }), exceptions: [{ round: 1, runId: "protected" }] },
  };
  const step = 'verified-exit lab @id:Canvas within 3s row 1';
  const result = evaluateRelease(item, [{
    project: 'standard · reader', status: 'passed', steps: [{ step, status: 'passed' }],
  }], [{ profile: 'reader', steps: [step] }], { unresolved: true }, "protected");
  assert.equal(result.state, 'incomplete');
  assert.equal(result.coverage[0].missing, 0);
  assert.match(result.reason, /cleanup unverified/);
});

test('an authentication exception cannot approve a later exit failure after successful cleanup', () => {
  const item = {
    status: 'auth_required', round: 1, mode: 'standard', profiles: ['reader'],
    release: releaseSettings({ build: 'sample-1', environment: 'lab' }),
    results: [{ round: 1, runId: 'paused' }],
  };
  const step = 'verified-exit lab @id:Canvas within 3s row 1';
  const scenarios = [{ profile: 'reader', steps: [step] }];
  const approval = { approvedBy: 'Reviewer', reason: 'Review paused run' };
  recordException(item, approval);
  const paused = evaluateRelease(item, [], scenarios, { authRequired: true }, 'paused');
  assert.equal(paused.state, 'exception');
  item.status = 'testing';
  item.release.exceptions.push({ round: 1 }); // Legacy round-only record
  const tests = [{
    project: 'standard · reader', attempts: [{ status: 'failed' }],
    steps: [{ step, status: 'failed', exitAssertionRan: true }],
  }];
  const resumed = evaluateRelease(item, tests, scenarios, undefined, 'resumed');
  assert.equal(resumed.coverage[0].missing, 0);
  assert.equal(resumed.state, 'blocked');
  assert.deepEqual(resumed.exceptions, []);
  item.results.push({ round: 1, runId: 'resumed', release: resumed });
  for (const runId of [undefined, 'paused']) {
    assert.throws(() => recordException(item, { ...approval, runId }), { status: 409 });
  }
  const fresh = recordException(item, { ...approval, runId: 'resumed', reason: 'Reviewed exit failure' });
  const reviewed = evaluateRelease(item, tests, scenarios, undefined, 'resumed');
  assert.deepEqual(reviewed.exceptions.map(entry => entry.id), [fresh.id]);
  assert.equal(reviewed.state, 'exception');
  assert.equal(reviewed.underlying, 'blocked');
  assert.equal(paused.exceptions.length, 1);
});
