import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validStep } from './step-syntax.mjs';

test('Windows and migration validation require complete scoped selectors', () => {
  for (const app of [undefined, { kind: 'windows' }]) {
    assert.ok(validStep('click @scope:desk/action', app));
    assert.ok(validStep('fill @scope:desk/pane/amount = 18', app));
    assert.equal(validStep('click @scope:Quarterly report', app), false);
    assert.equal(validStep('fill @scope:desk/amount = a = b', app), false);
    assert.equal(validStep('click @scope:desk//action', app), false);
  }
});

test('web and Electron treat the Windows scope prefix as literal label text', () => {
  for (const kind of ['web', 'electron']) {
    for (const label of ['@scope:Quarterly report', '@scope:desk/amount']) {
      assert.ok(validStep('click ' + label, { kind }));
      assert.ok(validStep('fill ' + label + ' = a = b', { kind }));
      assert.ok(validStep('available ' + label, { kind }));
      assert.ok(validStep('choose Open / ' + label, { kind }));
      assert.equal(validStep('exact-name ' + label + ' = Ready', { kind }), false);
    }
    assert.equal(validStep('fill @scope:password = example', { kind }), false);
    assert.equal(validStep('click @scope:desk|reload', { kind }), false);
  }
});
