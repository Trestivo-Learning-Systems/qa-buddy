import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeTestOptions } from './sessions.mjs';

test('test option normalization is explicit and rejects unsupported runner inputs', () => {
  assert.deepEqual(normalizeTestOptions(), {
    browser: 'chromium',
    network: 'none',
    locale: '',
    timezone: '',
    checks: { accessibility: false, visual: false, performance: false, api: false },
  });
  assert.equal(
    normalizeTestOptions({ browser: 'webkit', locale: 'ja-JP', checks: { api: true } }).browser,
    'webkit',
  );
  assert.throws(() => normalizeTestOptions({ browser: 'safari' }), /Chromium/);
  assert.throws(() => normalizeTestOptions({ network: 'unlimited' }), /network/);
  assert.throws(() => normalizeTestOptions({ locale: 'x-private' }), /locale/);
});
