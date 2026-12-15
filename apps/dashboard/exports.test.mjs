import assert from 'node:assert/strict';
import test from 'node:test';
import { csv, briefing, junit, spreadsheet } from './exports.js';
const data = {
  run: { id: 'one', project: '<script>', passed: 0, failed: 1, skipped: 1, flaky: 0, duration_ms: 1300 },
  tests: [
    {
      title: '=bad()',
      status: 'timedOut',
      error_message: '<tag> & "quoted"\u0001',
      steps: [{ step: 'Click "Pay"', status: 'failed', durationMs: 22 }],
    },
    { title: 'Deferred', status: 'skipped' },
  ],
};
test('CSV quotes fields and neutralizes formulas', () => {
  assert.ok(
    csv(['=', ' +', '-', '@', '\t'].map((s) => [s]))
      .split('\r\n')
      .slice(0, -1)
      .every((row) => row.trim().startsWith('"\'')),
  );
  assert.match(spreadsheet(data), /"'=bad\(\)"/);
  assert.match(spreadsheet(data), /Click ""Pay""/);
});
test('offline briefing escapes test content and includes failed steps', () => {
  const html = briefing(data);
  assert.doesNotMatch(html, /<script>|<tag>/);
  assert.match(html, /Click &quot;Pay&quot;/);
  assert.match(html, /default-src 'none'/);
});
test('JUnit reports timeouts as failures and preserves skipped counts', () => {
  const xml = junit(data);
  assert.match(xml, /tests="2" failures="1" errors="0" skipped="1" time="1.300"/);
  assert.match(xml, /&lt;tag&gt; &amp; &quot;quoted&quot;/);
  assert.match(xml, /<skipped\/>/);
  assert.doesNotMatch(xml, /\u0001/);
});
