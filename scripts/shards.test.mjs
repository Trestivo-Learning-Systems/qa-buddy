import { combine } from './shards.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
const meta = { build: 'beta.1', commit: 'abc', total: 2 };
function part(index) {
  const report = {
    config: { shard: { current: index, total: 2 } },
    stats: { startTime: new Date(1000 * index).toISOString(), duration: 500 },
    suites: [{ specs: [{ id: String(index), tests: [{ results: [{ status: 'passed' }] }] }] }],
  };
  return {
    manifest: { ...meta, index, hash: createHash('sha256').update(JSON.stringify(report)).digest('hex') },
    report,
  };
}
test('requires a complete, distinct shard set from the same build', () => {
  const joined = combine([part(1), part(2)], meta);
  assert.equal(joined.expectedChecks, 2);
  assert.equal(joined.stats.duration, 1500);
  assert.throws(() => combine([part(1)], meta), /Missing/);
  assert.throws(() => combine([part(1), part(1)], meta), /Duplicate/);
  assert.throws(() => combine([part(1), part(2)], { ...meta, commit: 'other' }), /Mixed/);
  const changed = part(2);
  changed.report.suites = [];
  assert.throws(() => combine([part(1), changed], meta), /Changed/);
});
