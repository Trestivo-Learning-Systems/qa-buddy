import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreGoal } from './navigation.mjs';

const target = {
  name: 'Reports',
  automationId: 'reports',
  selector: '@id:reports',
  role: 'button',
  enabled: true,
  controlType: 'MenuItem',
};
function view(count, partial = false) {
  const controls = Array.from({ length: count - 1 }, () => ({ role: 'text', name: 'Label' }));
  controls.push(target);
  return {
    controls: controls.slice(0, 200),
    text: 'Home',
    backend: 'uia3',
    windowToken: '1',
    windowIdentity: 'a'.repeat(64),
    partial,
    truncated: count > 200,
    coverageReasons: [...(count > 200 ? ['inventoryLimit'] : []), ...(partial ? ['opaqueRegion'] : [])],
    ...(count > 200 || partial ? { navigation: [target], navigationStamp: 'b'.repeat(64) } : {}),
  };
}

async function explore(initial, live = initial) {
  const clicks = [];
  let scans = 0,
    prompt;
  const result = await exploreGoal({
    driver: {
      snapshot: async () => (clicks.length ? { ...view(1), text: 'Reports' } : scans++ ? live : initial),
      screenshot: async () => Buffer.from('image'),
      step: async (...args) => clicks.push(args),
    },
    kind: 'windows',
    goal: 'Find reports',
    history: [],
    steps: [],
    observe() {},
    interpret: async (input) => {
      prompt = input;
      return { answer: 'Try reports', selector: target.selector };
    },
  });
  return { clicks, prompt, result };
}

for (const [count, partial] of [
  [199, false],
  [200, false],
  [201, false],
  [201, true],
  [199, true],
]) {
  test('Windows exploration verifies the last of ' + count + ' controls, partial=' + partial, async () => {
    const initial = view(count, partial);
    const { clicks, prompt, result } = await explore(initial);
    assert.equal(prompt.route.reviewOnly, false);
    assert.deepEqual(prompt.controls, [target]);
    assert.deepEqual(clicks, [
      [
        'click @id:reports',
        initial.navigationStamp ? { navigationStamp: initial.navigationStamp } : undefined,
      ],
    ]);
    assert.equal(result.more, true);
    if (partial) assert.match(result.guidance, /incomplete accessibility/);
    if (count > 200) assert.match(result.guidance, /200 controls/);
  });
}

test('unverified, ambiguous, unsafe or stale Windows targets cannot be clicked', async () => {
  const base = view(201, true);
  for (const change of [
    { navigationStamp: undefined },
    { navigation: [target, target] },
    { navigation: [] },
    { navigation: [{ ...target, enabled: false }] },
    { navigation: [{ ...target, name: 'Save' }] },
    { coverageReasons: ['opaqueRegion', 'inventoryLimit', 'depthLimit'] },
    { coverageReasons: ['opaqueRegion', 'inventoryLimit', 'foreignTree'] },
  ]) {
    const { clicks, prompt } = await explore({ ...base, ...change });
    assert.equal(prompt.route.reviewOnly, true);
    assert.deepEqual(clicks, []);
  }
  for (const change of [{ windowToken: '2' }, { navigationStamp: 'c'.repeat(64) }, { navigation: [] }]) {
    const { clicks, result } = await explore(base, { ...base, ...change });
    assert.deepEqual(clicks, []);
    assert.match(result.guidance, /changed/);
  }
});

function supervised(initial, next = view(1)) {
  const calls = [],
    notices = [],
    history = [],
    steps = [];
  let current = initial;
  const driver = {
    snapshot: async () => current,
    screenshot: async () => Buffer.from('test'),
    step: async (...args) => {
      calls.push(args);
      current = next;
      return { matched: true, scans: 2 };
    },
  };
  const options = {
    driver,
    notices,
    kind: 'windows',
    target: 'app:sample',
    route: {},
    history,
    steps,
    goal: 'Open reports',
    observe() {},
    interpret: async () => ({ answer: 'review', selector: target.selector }),
  };
  return {
    calls,
    notices,
    steps,
    history,
    options,
    change: (state) => {
      current = state;
    },
    run: (reply) => exploreGoal({ ...options, reply }),
  };
}

test('custom invoke and ID-labeled icons need review, a fresh stamp and one exact selector', async () => {
  for (const custom of [
    { ...target, controlType: 'CustomInvoke' },
    { ...target, controlType: 'Button', name: '', automationId: 'navReports', selector: '@id:navReports' },
  ]) {
    const initial = { ...view(201, true), navigation: [custom] };
    const s = supervised(initial);
    const paused = await s.run();
    assert.equal(s.calls.length, 0);
    assert.equal(paused.clarification.options.length, 1);
    await s.run({ id: paused.clarification.id, choice: 0 });
    assert.deepEqual(s.calls, [['click ' + custom.selector, { navigationStamp: initial.navigationStamp }]]);
    for (const navigation of [
      [custom, custom],
      [{ ...custom, enabled: false }],
      [{ ...custom, name: 'Save' }],
    ]) {
      const blocked = supervised({ ...initial, navigation });
      assert.deepEqual((await blocked.run()).clarification.options, []);
      assert.deepEqual(blocked.calls, []);
    }
    const stale = supervised(initial);
    const { clarification } = await stale.run();
    stale.change({ ...initial, navigationStamp: 'f'.repeat(64) });
    assert.match((await stale.run({ id: clarification.id, choice: 0 })).guidance, /changed/);
    assert.deepEqual(stale.calls, []);
  }
});
test('diagnostics separate native omissions from action filtering without screen content', async () => {
  const s = supervised({
    ...view(201, true),
    navigationExcluded: { noInvoke: 8, private: 94 },
    navigation: [{ ...target, controlType: 'Button', name: 'PRIVATE', selector: '@id:x', automationId: 'x' }],
  });
  await s.run();
  assert.match(s.notices[0], /noInvoke=8.*navigationLabel=1.*eligible=0/);
  assert.doesNotMatch(s.notices[0], /private|reports|@id/i);
});

const binding = { key: 'F8', label: 'Entry form', expected: 'Entry panel', binding: '@id:entry' };
function shortcutScenario(next) {
  const initial = {
    ...view(201, true),
    navigation: [],
    shortcutStamp: '8'.repeat(64),
    bindings: { F8: binding.binding },
  };
  const s = supervised(initial, next === 'same' ? initial : next);
  s.options.shortcuts = [binding];
  s.options.interpret = async () => ({ answer: 'F8 visible', selector: 'shortcut F8 -> Entry panel' });
  return { ...s, initial };
}
test('verified navigation shortcut requires explicit consent and confirmed transition before recording', async () => {
  const s = shortcutScenario({ ...view(1), text: 'Entry panel' });
  const { clarification } = await s.run();
  assert.deepEqual(clarification.keys, ['F8']);
  assert.equal(s.calls.length, 0);
  const retry = await s.run({ id: clarification.id, choice: 0 });
  assert.equal(s.calls.length, 0);
  const reply = { id: retry.clarification.id, choice: 0, confirmKey: 'F8' };
  assert.equal((await s.run(reply)).more, true);
  assert.deepEqual(s.steps, ['shortcut F8 -> Entry panel']);
  assert.equal(s.history.length, 1);
  await assert.rejects(s.run(reply), /expired/);
  assert.equal(s.calls.length, 1);
});
test('conflicts, absent maps and focus changes never send a key', async () => {
  for (const bindings of [{ F8: '' }, { F8: 'Other' }, {}]) {
    const s = shortcutScenario();
    s.change({ ...s.initial, bindings });
    assert.deepEqual((await s.run()).clarification.options, []);
  }
  for (const shortcuts of [[], [binding, binding], [{ ...binding, key: 'Ctrl+F8' }]]) {
    const s = shortcutScenario();
    s.options.shortcuts = shortcuts;
    assert.deepEqual((await s.run()).clarification.options, []);
  }
  for (const change of [{ windowToken: '9' }, { shortcutStamp: '9'.repeat(64) }, { bindings: { F8: '' } }]) {
    const s = shortcutScenario();
    const { clarification } = await s.run();
    s.change({ ...s.initial, ...change });
    await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(s.calls.length, 0);
  }
});
test('unchanged or unconfirmed shortcut result stops without learning or automatic retry', async () => {
  for (const uncertain of [true, false]) {
    const s = shortcutScenario('same');
    if (uncertain)
      s.options.driver.step = async () => {
        s.calls.push(1);
        return { matched: false };
      };
    const { clarification } = await s.run();
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(result.more, false);
    assert.equal(result.clarification, undefined);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length + s.history.length, 0);
  }
});

test('a map-only shortcut can be confirmed only when UIA has no contradicting accelerator', async () => {
  const s = shortcutScenario({ ...view(1), text: 'Entry panel' });
  s.options.shortcuts = [{ key: 'F8', label: 'Entry form', expected: 'Entry panel' }];
  assert.deepEqual((await s.run()).clarification.options, []);
  s.change({ ...s.initial, bindings: {} });
  const fresh = await s.run({ id: s.options.route.question.id, hint: '' });
  assert.deepEqual(fresh.clarification.keys, ['F8']);
  assert.equal(s.calls.length, 0);
  await s.run({ id: fresh.clarification.id, choice: 0, confirmKey: 'F8' });
  assert.deepEqual(s.calls, [
    ['shortcut F8 -> Entry panel', { shortcutStamp: s.initial.shortcutStamp, binding: '' }],
  ]);
});

test('menu discovery uses a stamped selector, never model keystrokes', async () => {
  const entry = {
    ...target,
    name: 'F7 Reports',
    controlType: 'MenuShortcut',
    automationId: 'groupReports',
    selector: '@id:groupReports',
  };
  const initial = { ...view(201, true), navigation: [entry] };
  const s = supervised(initial, { ...view(1), text: 'Reports menu' });
  s.options.interpret = async () => ({ answer: 'open', selector: entry.selector });
  await s.run();
  assert.deepEqual(s.calls, [['click @id:groupReports', { navigationStamp: initial.navigationStamp }]]);
  assert.deepEqual(s.steps, []);
  for (const selector of ['F7', 'shortcut F7 -> Reports', '@id:unknown']) {
    const attempt = supervised(initial);
    attempt.options.interpret = async () => ({ answer: 'guess', selector });
    await attempt.run();
    assert.equal(attempt.calls.length, 0);
  }
  const stale = supervised(initial);
  stale.options.interpret = async () => {
    stale.change({ ...initial, navigationStamp: 'c'.repeat(64) });
    return { answer: 'open', selector: entry.selector };
  };
  await stale.run();
  assert.equal(stale.calls.length, 0);
});

test('blank editor launch needs an explicit goal and a verified, unambiguous ellipsis button', async () => {
  const entry = {
    ...target,
    name: 'New...',
    controlType: 'BlankFormLauncher',
    selector: 'New...',
    automationId: 'btnNew',
  };
  const goal = 'Open a blank new supplier form and stop before saving.';
  for (const [request, navigation, expected] of [
    [goal, [entry], 1],
    [goal, [{ ...entry, automationId: '129500' }], 1],
    ['Do not open a blank supplier form and stop before saving.', [entry], 0],
    ['Open a supplier', [entry], 0],
    ['Open a blank supplier form and save', [entry], 0],
    [goal, [entry, entry], 0],
    [goal, [entry, { ...entry, name: 'Add…', selector: 'Add…', automationId: 'btnAdd' }], 0],
    [goal, [{ ...entry, controlType: 'Button' }], 0],
    [goal, [{ ...entry, name: 'Add' }], 0],
    [goal, [{ ...entry, enabled: false }], 0],
  ]) {
    const s = supervised({ ...view(201, true), navigation }, { ...view(1), text: 'Editor' });
    s.options.goal = request;
    s.options.interpret = async () => ({ answer: 'open', selector: entry.selector });
    await s.run();
    assert.equal(s.calls.length, expected);
  }
});
