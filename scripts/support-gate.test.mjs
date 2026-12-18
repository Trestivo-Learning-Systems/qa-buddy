import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCoverage } from './support/test-gate.mjs';

test('functional candidates require a matching regression test', () => {
  assert.throws(() => checkCoverage(['apps/api/support.mjs']), /regression test/);
  assert.deepEqual(checkCoverage(['apps/api/support.mjs', 'apps/api/support.test.mjs']).production, [
    'apps/api/support.mjs',
  ]);
  assert.deepEqual(checkCoverage(['docs/support.md']).production, []);
  assert.deepEqual(checkCoverage(['scripts/support-integration.mjs']).tests, [
    'scripts/support-integration.mjs',
  ]);
});
