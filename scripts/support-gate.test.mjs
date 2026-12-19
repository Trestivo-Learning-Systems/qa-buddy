import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCoverage, dependencyManifest } from './support/test-gate.mjs';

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

test('the gate reuses only builds with identical trusted dependency inputs', () => {
  const lock = (version, pkg = '1.2.3', integrity = 'record') =>
    dependencyManifest(
      Buffer.from(
        JSON.stringify({
          version,
          packages: {
            '': { version, dependencies: { dependency: '^1' } },
            'node_modules/dependency': { version: pkg, integrity },
          },
        }),
      ),
    );
  assert.equal(lock('0.2.0-beta.15'), lock('0.2.0-beta.16'));
  assert.notEqual(lock('1'), lock('1', '1.2.4'));
  assert.notEqual(lock('1'), lock('1', '1.2.3', 'changed'));
  assert.notEqual(
    dependencyManifest('{"dependencies":{"a":"1"}}'),
    dependencyManifest('{"dependencies":{"a":"2"}}'),
  );
  assert.throws(() => dependencyManifest('invalid'));
});
