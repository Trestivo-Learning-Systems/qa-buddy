import assert from 'node:assert/strict';
import test from 'node:test';

const { formatReport, report } = await import('./reports.mjs');

test('report validates filters without opening a database connection', async () => {
  await assert.rejects(() => report(new URLSearchParams({ days: '12' })), /Choose 7/);
});

test('report formatting provides stable empty and rate shapes', () => {
  const value = formatReport({ days: '7', project: 'Demo', target: 'app:shop' }, [
    [],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
  ]);
  assert.deepEqual(value.filters, { days: '7', project: 'Demo', target: 'app:shop' });
  assert.equal(value.summary.pass_rate, null);
  assert.equal(value.noBaseline, true);
  for (const key of ['trends', 'lanes', 'hotspots', 'slow', 'flaky', 'runs', 'actions', 'regressions'])
    assert.deepEqual(value[key], []);
});

test('report excludes skipped checks from pass rate', () => {
  const value = formatReport({ days: '30', project: null, target: null }, [
    [{ runs: 1, checks: 4, passed: 2, failed: 1, skipped: 1, flaky: 0, duration_ms: '9', latest_at: null }],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
  ]);
  assert.equal(value.summary.pass_rate, 66.7);
  assert.equal(value.summary.skipped, 1);
});
