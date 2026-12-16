import assert from 'node:assert/strict';
import test from 'node:test';
import { measures, buildHandbook } from './handbook.mjs';
import { validStep } from '../runner/steps.mjs';
import { destination } from '../runner/discovery.mjs';
import { confirmStep, supervise, pending } from './sessions.mjs';

const empty = { workflows: [], defects: [], rules: [], defaults: [], events: [], profiles: [] };
test('no percentages without denominators', () => {
  const rows = measures(empty, []);
  assert.equal(rows.length, 8);
  assert.ok(rows.every((m) => m.value === null));
});
test('count rounds once and distinguish prompts from saved choices and confirmed defects', () => {
  const events = [
    { kind: 'start', round: 1 },
    { kind: 'request', round: 1, scope: 'a' },
    { kind: 'request', round: 1, scope: 'a' },
    { kind: 'completed', round: 1, passed: 1, failed: 0 },
    { kind: 'start', round: 2 },
    { kind: 'reuse', round: 2 },
    { kind: 'completed', round: 2, passed: 1, failed: 0 },
    { kind: 'start', round: 3, auth: true },
  ];
  const observation = (round) => ({ round, passed: true, steps: [{ decision: { choice: 'Pickup' } }] });
  const data = {
    ...empty,
    workflows: [
      { flow: 'a', observations: [observation(1), observation(2)] },
      { flow: 'b', observations: [] },
    ],
    scan: { screens: [1, 2], known: [1, 2, 3] },
    rules: [{ flow: 'a' }],
    defects: [{ outcome: 'caught' }, { outcome: 'escaped' }],
  };
  assert.deepEqual(
    measures(data, events).map((m) => m.value),
    [66.7, 50, 33.3, 66.7, 50, 100, 50, 50],
  );
  data.workflows[0].observations[1].steps[0].decision.choice = 'Delivery';
  assert.equal(measures(data, events)[5].value, 0);
});
test('a failed expectation is evidence of neither permission nor approved intent', () => {
  const workflow = {
    name: 'Admin',
    role: 'reader',
    project: 'standard · reader',
    flow: '12345678',
    configurations: [],
    steps: ['absent Manage'],
    expected: ['absent Manage'],
    observations: [{ at: new Date(), passed: false, steps: [{ step: 'absent Manage', status: 'failed' }] }],
  };
  const sections = buildHandbook({ ...empty, workflows: [workflow] });
  const rows = (title) => sections.find((s) => s.title === title).rows;
  assert.equal(rows('Approved business rules').length, 0);
  assert.equal(rows('Role and permission matrix').length, 0);
  assert.match(rows('Observed behavior')[0][2], /failed/);
  assert.equal(rows('Expected test outcomes')[0][2], 'absent Manage');
});
test('workflow choices require explicit alternatives and local browser support', () => {
  const web = { kind: 'web' };
  assert.ok(validStep('choose Pickup / Delivery', web));
  for (const s of ['choose Pickup', 'choose A / A', 'choose A / B | click Submit', 'choose A / {{caseId}}'])
    assert.equal(validStep(s, web), false);
  assert.equal(validStep('choose A / B', { kind: 'web', remote: true }), false);
  assert.equal(validStep('choose A / B', { kind: 'windows' }), false);
});
test('prompts reject stale tokens, unsupported choices and unauthorized defaults', async () => {
  const wait = confirmStep('demo', 'click Save', 'standard', { choices: ['Save'], reusable: false });
  const { token } = pending();
  assert.throws(() => supervise({ token: 'stale', approve: true, choice: 0 }));
  assert.throws(() => supervise({ token, approve: true, choice: 2 }));
  assert.throws(() => supervise({ token, approve: true, choice: 0, remember: true, note: 'always' }));
  supervise({ token, approve: true, choice: 0 });
  assert.equal((await wait).remember, false);
  assert.equal(pending(), null);
});
test('navigation rejects cross-origin, destructive and parameterized destinations', () => {
  const root = 'https://sandbox.test/';
  assert.equal(destination(root, '/help', 'Help'), root + 'help');
  for (const href of [
    '/delete',
    '/orders?submit=1',
    '/log-out',
    '/a%2fremove',
    'https://other.test',
    'javascript:alert(1)',
  ])
    assert.equal(destination(root, href, 'Details'), null);
});
