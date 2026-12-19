import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertion, hasExitContext, hasExitRequirement, requirementLines, validStep } from './step-syntax.mjs';

test('detect reviewed requirements before target conversion without matching ordinary labels', () => {
  const mapping = 'as reader: verified-exit lab @id:Panel within 3s row 2';
  assert.equal(hasExitContext(JSON.stringify({ scenario: mapping })), true);
  assert.equal(hasExitContext('Review of verified-exit lab @id:Panel within 3s row 2.'), true);
  assert.equal(hasExitContext('see verified-exit guide | absent verified-exit label'), false);
  for (const line of [mapping, '- ' + mapping, 'see Ready\r\n  2. ' + mapping, 'see Ready | verified-exit lab']) {
    assert.equal(hasExitRequirement(line), true);
  }
  assert.equal(hasExitRequirement('see verified-exit guide | absent verified-exit label'), false);
});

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

test('state verbs remain ordinary requirement text outside Windows', () => {
  const lines = ['select-item details', 'set-check preference', 'as guest: edge: Set-Radio options'];
  for (const kind of ['web', 'electron', 'android', 'ios', undefined])
    assert.deepEqual(requirementLines(lines.join('\n'), kind), lines.map(line => 'see ' + line));
  assert.deepEqual(requirementLines(lines.join('\n'), 'windows'), lines);
});

test('Windows state actions require bounded IDs, exact values and a separate assertion', () => {
  for (const step of ['select-item @id:Region = North shore', 'set-check @scope:Main/Archive = OFF',
    'set-radio @id:Local = ON']) {
    assert.ok(validStep(step));
    assert.ok(validStep(step, { kind: 'windows' }));
    assert.ok(!validStep(step, { kind: 'web' }));
    assert.deepEqual(requirementLines(step, 'windows'), [step]);
    assert.ok(!assertion.test(step));
  }
  for (const step of ['set-check @id:Archive = Maybe', 'set-radio @id:Local = OFF', 'select-item Region = North',
    'set-check @scope:Main//Archive = ON', 'select-item @id:secret = North', 'select-item @id:Region = A | click B'])
    assert.ok(!validStep(step));
});

test('Windows selectors distinguish ordinary words from PIN fields', () => {
  for (const id of ['Ping', 'Pinboard', 'PING', 'PINBOARD', 'pingStatus', 'SpinBox', 'pinwheel', 'shippingAddress']) {
    assert.equal(validStep('click @scope:Panel/' + id), true, id);
    assert.equal(validStep('select-item @id:' + id + ' = Ready'), true, id);
  }
  for (const id of ['PIN', 'pin_entry', 'PinDialog', 'securityPin', 'customerPIN', 'txtPINEntry', 'pincode']) {
    assert.equal(validStep('fill @scope:Panel/' + id + ' = Sample'), false, id);
    assert.equal(validStep('select-item @id:' + id + ' = Ready'), false, id);
  }
});
