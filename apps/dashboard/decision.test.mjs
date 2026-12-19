import test from 'node:test';
import assert from 'node:assert/strict';
import { actionPayload, decision, roundSummary, roundTrail } from './decision.js';

test('the latest result in the current round determines the release panel after resume', () => {
  const item = {
    release: { verified: true }, round: 1,
    results: [{ round: 1, release: { underlying: 'incomplete', reason: 'Sign-in paused' } }],
  };
  assert.match(decision(item), /Sign-in paused/);
  item.results.push({ round: 1, release: { underlying: 'ready', reason: 'All rows verified' } });
  assert.match(decision(item), /<h2>Ready<\/h2>/);
  assert.doesNotMatch(decision(item), /Sign-in paused/);
  item.round++;
  assert.doesNotMatch(decision(item), /All rows verified/);
});

test('terminal campaign errors offer no release exception', () => {
  const item = {
    status: 'error', release: { verified: true }, round: 1,
    results: [{ round: 1, release: { underlying: 'incomplete', reason: 'Cleanup unverified' } }],
  };
  assert.match(decision(item), /Cleanup unverified/);
  assert.doesNotMatch(decision(item), /data-action="exception"/);
});

test('only campaign states accepted by the API offer exceptions for blocked results', () => {
  const item = {
    release: { verified: true }, round: 1,
    results: [{ round: 1, runId: 'prior', release: { underlying: 'blocked' } }],
  };
  for (const status of ['stopped', 'testing', 'reporting', 'queued', undefined])
    assert.doesNotMatch(decision({ ...item, status }), /data-action="exception"/, status);
  for (const status of ['waiting', 'failed', 'exhausted', 'passed', 'auth_required'])
    assert.match(decision({ ...item, status }), /data-action="exception"/, status);
  item.results[0].release.underlying = 'ready';
  assert.doesNotMatch(decision({ ...item, status: 'passed' }), /data-action="exception"/);
});

test('partial rounds retain passed counts without a success mark', () => {
  const complete = { round: 1, passed: 1, failed: 0, skipped: 0 };
  const render = result => roundTrail({ round: 1, limit: 1, results: [result] });
  for (const partial of [
    { ...complete, release: { coverage: [{ required: true, missing: 2 }] } },
    { ...complete, interrupted: true },
    { ...complete, skipped: 1 },
  ]) {
    assert.match(roundSummary(partial), /1 passed.*0 failed.*Incomplete/);
    assert.match(render(partial), /mark incomplete.*aria-label="[^"]*Incomplete/);
    assert.doesNotMatch(render(partial), /mark passed|✓/);
  }
  assert.match(render(complete), /mark passed.*✓/);
  assert.match(render({ ...complete, failed: 1, interrupted: true }), /mark failed.*×/);
});

test('exception submissions identify the reviewed result and history labels previous runs', () => {
  const item = {
    round: 1, release: { exceptions: [{ round: 1, runId: 'paused' }] },
    results: ['paused', 'resumed'].map(runId => ({ round: 1, runId, release: { underlying: 'blocked' } })),
  };
  const button = { dataset: { action: 'exception' }, closest: () => ({ querySelectorAll: () => [] }) };
  assert.equal(actionPayload(item, button).runId, 'resumed');
  assert.match(decision(item), /round 1 · run paused/);
});
