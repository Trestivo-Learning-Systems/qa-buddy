import test from 'node:test';
import assert from 'node:assert/strict';

test('setup wizard keeps the guided campaign control distinct from the existing demo controls', async () => {
  const source = await import('node:fs/promises').then(({ readFile }) =>
    readFile(new URL('./setup-wizard.js', import.meta.url), 'utf8'),
  );
  assert.match(source, /Open guided campaign/);
  assert.doesNotMatch(source, /Start demo/);
  assert.match(source, /qa-buddy-setup-collapsed/);
});
