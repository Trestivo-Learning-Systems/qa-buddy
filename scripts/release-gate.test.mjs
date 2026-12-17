import assert from 'node:assert/strict';
import test from 'node:test';
import { gate } from './release-gate.mjs';
import { triage } from '../apps/dashboard/decision.js';

const provenance = { verified: true, build: '12', environment: 'qa', commit: 'aa' };
const expected = { ...provenance, campaign: 'campaign', round: 2 };
const release = { state: 'ready', underlying: 'ready', provenance,
  coverage: [{ required: true, planned: 1, completed: 1, missing: 0 }] };
const result = { passed: 1, total: 1, failed: 0, skipped: 0, round: 2, release };
const item = { id: 'campaign', status: 'passed', release: provenance, round: 2, results: [result] };

test('strict gate rejects stale evidence, exceptions, missing cleanup and skipped checks', () => {
  assert.ok(gate(item, expected).ready);
  for (const change of [{ campaign: 'other' }, { commit: 'bb' }, { build: '11' },
    { environment: 'prod' }, { round: 1 }])
    assert.equal(gate(item, { ...expected, ...change }).ready, false);
  for (const change of [{ status: 'testing' }, { fixture: 'managed' }, { results: [] },
    { results: [{ ...result, skipped: 1 }] },
    { results: [{ ...result, release: { ...release, state: 'exception' } }] },
    { results: [{ ...result, release: { ...release, coverage: [] } }] }])
    assert.equal(gate({ ...item, ...change }, expected).ready, false);
});

test('failure review isolates environments, identifies adapter issues and reports cleanup', () => {
  const failure = { project: 'standard', title: 'payment', error: { message: 'Adapter unavailable' },
    steps: [{ step: 'outcome payment QA42', status: 'failed', durationMs: 12 }] };
  const failed = { ...result, startedAt: '2026-01-03', fixtureReceipt: { cleaned: true } };
  const prior = { ...result, startedAt: '2026-01-01', tests: [failure], failures: [] };
  const current = { ...item, fixture: 'managed', results: [prior] };
  const text = triage(current, failed, failure, [current, { ...current, release: { environment: 'other' } }]).join(' ');
  assert.match(text, /adapter connectivity/);
  assert.match(text, /0 of 1/);
  assert.match(text, /Last clean build 12/);
  assert.match(text, /Cleanup confirmed/);
});
