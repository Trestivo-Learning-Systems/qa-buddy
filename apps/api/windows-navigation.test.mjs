import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreGoal, sessionMap, combineMaps, windowsDecision } from './navigation.mjs';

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

test('exact Windows clicks never offer a substitute when button navigation cannot resolve them', async () => {
  for (const key of ['@id:item', '@scope:shell/item', '@scope:shell/pane/item']) {
    for (const [controlType, role] of [['Button', 'button'], ['Edit', 'input'], ['Text', 'text']]) {
      const item = { ...target, name: 'Item', automationId: 'item', selector: '@id:item', controlType, role };
      for (const matches of [[item], [], [item, item], [{ ...item, enabled: false }]]) {
        const driver = { snapshot: async () => ({ ...view(1), controls: [...matches, target] }) };
        assert.equal(await windowsDecision(driver, 'click ' + key), null);
        assert.deepEqual((await windowsDecision(driver, 'click Missing')).choices.includes(target.selector), true);
      }
      const controls = [{ ...item, sensitive: true }, target];
      await assert.rejects(windowsDecision({ snapshot: async () => ({ controls }) }, 'click ' + key), /unavailable/);
    }
  }
});

test('sensitive Windows clicks are blocked only in the owning window for scoped IDs', async () => {
  const item = { ...target, sensitive: true };
  const snapshot = { ...view(1), windowPath: ['shell'], controls: [item] };
  const driver = { snapshot: async () => snapshot };
  for (const truncated of [false, true]) {
    snapshot.truncated = truncated;
    for (const key of ['@id:reports', '@scope:shell/reports'])
      await assert.rejects(windowsDecision(driver, 'click ' + key), /unavailable/);
    for (const path of ['pane', 'pane/dialog'])
      assert.equal(await windowsDecision(driver, 'click @scope:shell/' + path + '/reports'), null);
  }
  item.selector = '@scope:shell/pane/reports';
  await assert.rejects(windowsDecision(driver, 'click ' + item.selector), /unavailable/);
  assert.equal(await windowsDecision(driver, 'click @scope:shell/other/reports'), null);
});

test('blocked Windows clicks cannot become corrections or fall through to native execution', async () => {
  const other = { ...target, name: 'Catalog', automationId: 'catalog', selector: '@id:catalog' };
  for (const blocked of [
    { ...target, sensitive: true },
    { ...target, isPassword: true, selector: target.name },
    { ...target, name: 'Recovery Code' },
    { ...target, name: 'OTPEntry', sensitive: false },
    { ...target, automationId: 'tokenBox', selector: '@id:tokenBox' },
  ]) {
    const snapshot = { ...view(1), controls: [blocked, other] };
    const driver = { snapshot: async () => snapshot };
    const correction = await windowsDecision(driver, 'click Missing');
    assert.deepEqual(correction.choices, [other.selector]);
    assert.equal(correction.reusable, true);
    assert.equal(await windowsDecision(driver, 'click Catalog'), null);
    for (const truncated of [false, true]) {
      snapshot.truncated = truncated;
      for (const key of [blocked.name, '@id:' + blocked.automationId]) {
        await assert.rejects(windowsDecision(driver, 'click ' + key), /unavailable/);
        await assert.rejects(windowsDecision(driver, 'choose ' + key + ' \/ Catalog'), /unavailable/);
      }
    }
  }
});

test('a pending correction stops if the requested name becomes sensitive on the pinned window', async () => {
  const state = { ...view(1), controls: [target, { ...target, name: 'Archive', automationId: 'box', selector: '@id:box' }] };
  const clicks = [];
  const driver = { snapshot: async () => state, step: async step => clicks.push(step) };
  const correction = await windowsDecision(driver, 'click Catalog');
  state.controls[1] = { ...state.controls[1], name: 'Catalog', sensitive: true };
  await assert.rejects(correction.perform(0), /changed/);
  assert.deepEqual(clicks, []);
});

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

test('Windows discovery retains sensitivity across repeated observations without storing edit labels', () => {
  const snapshot = properties => ({
    backend: 'uia3',
    controls: [{
      automationId: 'entryBox', controlType: 'Edit', role: 'input', enabled: true,
      name: 'Sample label', sensitive: false, ...properties,
    }],
  });
  for (const flag of [{ name: 'Verification Code' }, { name: 'One\u2011time code' }, { name: 'One\u058atime code' }, { sensitive: true }, { isPassword: true }]) {
    const first = sessionMap('windows');
    first.observe(snapshot({}));
    assert.equal(first.result.screens[0].controls[0].sensitive, false);
    first.observe(snapshot(flag));
    const second = sessionMap('windows');
    second.observe(snapshot({}));
    const scan = combineMaps([first.result, second.result]);
    assert.equal(scan.screens.length, 1);
    assert.equal(scan.screens[0].controls[0].sensitive, true);
    assert.doesNotMatch(JSON.stringify(scan), /Verification Code|Sample label|entryBox/);
  }
});

test('legacy sensitivity stays unknown in either inventory order unless a warning takes precedence', () => {
  const inventory = flag => {
    const map = sessionMap('windows');
    map.observe({ ...view(1), controls: [{ ...target, sensitive: flag }] });
    if (flag === undefined) delete map.result.screens[0].controls[0].sensitive;
    return map.result;
  };
  for (const flags of [[undefined, false], [false, undefined], [false, undefined, false],
    [undefined, true], [true, undefined], [false, false]]) {
    const scan = combineMaps(flags.map(inventory));
    assert.equal(scan.screens.length, 1);
    const expected = flags.includes(true) ? true : flags.includes(undefined) ? undefined : false;
    assert.equal(scan.screens[0].controls[0].sensitive, expected);
  }
});

test('Windows discovery redacts dotted credential labels and selectors before persistence', async () => {
  for (const term of ['verification.code', 'One.Time.Code', 'security.code', 'mfa.code', 'recovery.code', 'securityPin', 'PinDialog', 'pin_entry', 'pincode', 'customerPIN', 'cardCVV2']) {
    for (const properties of [{ name: term, selector: term }, { automationId: term, selector: '@id:' + term }]) {
      const action = { ...target, sensitive: false, treeUnique: true, ...properties };
      const snapshot = { ...view(1), controls: [action] };
      const map = sessionMap('windows');
      map.observe(snapshot);
      const legacy = structuredClone(map.result);
      legacy.screens[0].controls = [action];
      legacy.edges.push({ from: legacy.screens[0].path, to: 'Other', label: action.selector });
      for (const scan of [map.result, combineMaps([legacy])]) {
        assert.equal(JSON.stringify(scan).includes(term), false);
        const [control] = scan.screens[0].controls;
        assert.equal(control.sensitive, true);
        assert.deepEqual([control.name, control.selector, control.automationId], ['', '', '']);
      }
      await assert.rejects(windowsDecision({ snapshot: async () => snapshot }, 'click ' + action.selector), /unavailable/);
    }
  }
});

test('a sensitive button stays redacted and unavailable across observations and combined inventories', () => {
  const plain = view(1);
  const flagged = { ...plain, controls: [{ ...target, name: 'Recovery Code' }] };
  for (const observations of [[plain, flagged], [flagged, plain], [plain, flagged, plain]]) {
    const repeated = sessionMap('windows');
    for (const snapshot of observations) repeated.observe(snapshot);
    const separate = observations.map(snapshot => {
      const map = sessionMap('windows');
      map.observe(snapshot);
      return map.result;
    });
    for (const scan of [combineMaps([repeated.result]), combineMaps(separate)]) {
      const [control] = scan.screens[0].controls;
      assert.equal(control.sensitive, true);
      assert.equal(control.automationId, '');
      assert.equal(control.name, '');
      assert.equal(control.selector, '');
      assert.deepEqual(scan.known, []);
      assert.doesNotMatch(JSON.stringify(scan), /Reports|Recovery Code|@id:reports/);
    }
    repeated.observe({ ...plain, controls: [] }, 'click @id:reports');
    assert.deepEqual(repeated.result.edges, []);
  }
});

test('later sensitivity invalidates previously recorded Windows navigation routes', () => {
  for (const separate of [false, true]) {
    const first = sessionMap('windows');
    first.observe(view(1));
    first.observe({ ...view(2), controls: [{ role: 'text' }, { ...target, automationId: 'next', selector: '@id:next' }] }, 'click @id:reports');
    assert.deepEqual(first.result.screens[1].journey, ['@id:reports']);
    const last = separate ? sessionMap('windows') : first;
    last.observe({ ...view(1), controls: [{ ...target, sensitive: true }] });
    const scan = separate ? combineMaps([first.result, last.result]) : first.result;
    assert.deepEqual(scan.edges, []);
    assert.doesNotMatch(JSON.stringify(scan), /@id:reports/);
    assert.equal(scan.screens.find(screen => screen.controls.length === 2).journey, null);
  }
});

test('a missing sensitivity flag never clears a control and duplicate IDs are redacted across screens', () => {
  const map = sessionMap('windows');
  map.observe(view(1));
  assert.equal(map.result.screens[0].controls[0].sensitive, undefined);
  const action = { ...target, sensitive: false, automationId: 'hiddenAction', selector: '@id:hiddenAction' };
  const duplicate = { ...action, role: 'input', controlType: 'Edit', isPassword: true };
  const flagged = sessionMap('windows');
  flagged.observe({ ...view(1), controls: [duplicate, action] });
  assert.doesNotMatch(JSON.stringify(flagged.result), /hiddenAction/);
  map.observe({ ...view(1), controls: [action] });
  const combined = combineMaps([map.result, flagged.result]);
  assert.doesNotMatch(JSON.stringify(combined), /hiddenAction/);
  assert.ok(combined.screens.slice(1).every(screen =>
    screen.controls.every(control => control.sensitive && !control.automationId && !control.selector)));
});

test('hidden duplicates or older snapshots veto review across repeated and combined Windows scans', () => {
  function inventory(flags) {
    const map = sessionMap('windows');
    for (const treeUnique of flags)
      map.observe({ ...view(1), controls: [{ ...target, sensitive: false, treeUnique }] });
    return map.result;
  }
  for (const flags of [[true, true], [false, true], [true, false], [true, undefined, true], ['true']]) {
    const combined = combineMaps(flags.map(flag => inventory([flag])));
    for (const scan of [combined, inventory(flags)]) {
      assert.equal(scan.screens.length, 1);
      const [control] = scan.screens[0].controls;
      assert.equal(control.treeUnique === true, flags.every(flag => flag === true));
      assert.equal(control.selector, target.selector);
    }
  }
});

test('ordinary Windows labels containing credential substrings remain clickable', async () => {
  const withheld = ['Keyboard', 'Compass', 'Monkey', 'Hotpot'];
  for (const name of [...withheld, 'Ping', 'Pinboard', 'SpinBox', 'Pinwheel', 'PING', 'PINBOARD']) {
    const automationId = name.toLowerCase();
    const action = { ...target, name, automationId, selector: '@id:' + automationId, sensitive: false };
    const snapshot = { ...view(1), controls: [action] };
    const driver = { snapshot: async () => snapshot };
    assert.equal(await windowsDecision(driver, 'click ' + name), null);
    assert.equal(await windowsDecision(driver, 'click ' + action.selector), null);
    assert.deepEqual((await windowsDecision(driver, 'click Missing')).choices, [action.selector]);
    for (const selector of [name, action.selector]) {
      const map = sessionMap('windows');
      map.observe({ ...snapshot, controls: [{ ...action, selector, treeUnique: true }] });
      map.observe(view(1), 'click ' + selector);
      const scan = combineMaps([JSON.parse(JSON.stringify(map.result))]);
      const [start, end] = scan.screens;
      assert.equal(start.controls[0].selector, selector);
      assert.equal(start.controls[0].treeUnique, true);
      assert.equal(start.controls[0].sensitive, withheld.includes(name) ? undefined : false);
      assert.deepEqual(scan.edges, [{ from: start.path, to: end.path, label: selector }]);
      assert.deepEqual(end.journey, [selector]);
      assert.equal(scan.reached, 1);
    }
  }
});

test('withheld Migration uniqueness on a mixed form preserves approved tasks and reusable routes', async () => {
  const { advanceTask, beginTask } = await import('./goal-task.mjs');
  // The agent omits the password subtree and cannot certify any ID for review.
  const button = { ...target, controlType: 'Button', sensitive: false, treeUnique: false };
  for (const backend of ['uia2', 'uia3']) {
    const map = sessionMap('windows');
    const steps = [];
    const snapshot = { ...view(1), backend, taskStamp: 'c'.repeat(64), controls: [button] };
    const args = {
      kind: 'windows', steps, observe: map.observe,
      task: beginTask({ sandbox: true, goal: 'Open reports', data: 'City = Testville',
        destination: 'Reports', expected: 'Testville' }),
      driver: {
        snapshot: async () => snapshot,
        screenshot: async () => Buffer.from('sample'),
        step: async (step, proof) => {
          assert.equal(step, 'click @id:reports');
          assert.equal(proof.taskStamp, snapshot.taskStamp);
          snapshot.controls = [{ ...button, enabled: false }];
        },
      },
      interpret: async () => ({ action: 'click', selector: button.selector, answer: 'Open reports' }),
    };
    const proposal = await advanceTask(args);
    assert.equal(proposal.status, 'approval');
    assert.deepEqual(steps, []);
    assert.equal((await advanceTask({ ...args, approval: proposal.approval })).status, 'running');
    assert.deepEqual(steps, ['click @id:reports']);
    assert.deepEqual(map.result.screens.at(-1).journey, [button.selector]);
    assert(map.result.screens.every(screen => screen.controls.every(c => !c.treeUnique)));
  }
});

test('credential edits are redacted even when the provider reports a plain field', () => {
  for (const name of ['Payment PIN', 'Card CVV', 'CVC2', 'Enter PIN here', 'txtPinEntry']) {
    const edit = { name, automationId: 'entryField', role: 'textbox', controlType: 'Edit',
      enabled: true, sensitive: false, isPassword: false, treeUnique: true };
    const map = sessionMap('windows');
    map.observe({ ...view(1), controls: [edit, { ...edit, name: 'Shipping address', automationId: 'shippingAddress' }] });
    const [blocked, allowed] = map.result.screens[0].controls;
    assert.equal(blocked.sensitive, true);
    assert.equal(allowed.sensitive, false);
    assert.equal(JSON.stringify(map.result).includes(name), false);
    assert.doesNotMatch(JSON.stringify(map.result), /entryField/);
  }
});

test('a sensitive control ID cannot survive as a discovery window path', () => {
  const root = { ...view(1), windowPath: ['sharedRoot'] };
  const sensitive = { ...view(1), controls: [{ ...target, sensitive: true, automationId: 'sharedRoot' }] };
  const scan = (...snapshots) => {
    const map = sessionMap('windows');
    for (const snapshot of snapshots) map.observe(snapshot);
    return map.result;
  };
  for (const result of [
    scan({ ...sensitive, windowPath: root.windowPath }),
    scan(root, sensitive), scan(sensitive, root),
    combineMaps([scan(root), scan(sensitive)]),
    combineMaps([scan(sensitive), scan(root)]),
  ]) {
    assert.doesNotMatch(JSON.stringify(result), /sharedRoot/);
    assert.ok(result.screens.some(screen => screen.sensitiveRoot === true));
  }
});
