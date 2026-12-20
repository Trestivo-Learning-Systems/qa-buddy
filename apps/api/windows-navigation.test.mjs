import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmedShortcut } from '../runner/auth.mjs';
import { selectRecordingWindow, inspectShortcut, exploreGoal, sessionMap, combineMaps, windowsDecision } from './navigation.mjs';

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
    candidates: 1,
    controls: controls.slice(0, 200),
    text: 'Home',
    backend: 'uia3',
    verifiesDestinationInput: true,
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

function verifiedShortcut() {
  return { matched: true, scans: 2, windowToken: '1',
    shortcutEvidence: { reason: 'verified', scans: 2, scanMs: 32, foreground: 'source', focus: 'unchanged' } };
}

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
      const windowToken = current.windowToken;
      current = next;
      return { ...verifiedShortcut(), windowToken };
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
    editsComplete: true,
  };
  const s = supervised(initial, next === 'same' ? initial : next);
  s.options.shortcuts = [binding];
  s.options.interpret = async () => ({ answer: 'F8 visible', selector: 'shortcut F8 -> Entry panel' });
  return { ...s, initial };
}
test('verified navigation shortcut requires explicit consent and confirmed transition before recording', async () => {
  const s = shortcutScenario({ ...view(1), text: 'Entry panel', candidates: 1, shortcutFocus: 'stable',
    shortcutMatch: 'Entry panel', controls: [{ role: 'text', name: 'Entry panel', uniqueShortcutName: true }] });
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

const searchMenu = { ...target, automationId: 'lookup', selector: '@id:lookup' };
const adjacent = { ...target, name: 'Invoice search', controlType: 'CustomInvoke' };
const icon = {
  ...target, name: '◈', automationId: 'tool3', selector: '@id:tool3', controlType: 'CustomInvoke',
  helpText: 'Supplier lookup', description: 'Supplier search', shortcutHint: 'F6',
};
test('dense toolbar metadata distinguishes adjacent searches and a correction excludes the proposal', async () => {
  const s = supervised({ ...view(240, true), navigation: [adjacent, icon] });
  s.options.goal = 'Open supplier lookup';
  const prompts = [];
  s.options.interpret = async ({ controls }) => {
    prompts.push(controls);
    return { answer: 'Review', selector: adjacent.selector };
  };
  const first = await s.run();
  assert.match(first.clarification.options[1], /Supplier lookup.*Supplier search.*F6/);
  const corrected = await s.run({ id: first.clarification.id, hint: 'Wrong search, use suppliers instead' });
  assert.deepEqual(prompts[1].map(c => c.selector), [icon.selector]);
  assert.deepEqual(corrected.clarification.options, first.clarification.options.slice(1));
  assert.equal(s.calls.length, 0);
  await s.run({ id: corrected.clarification.id, choice: 0 });
  assert.equal(s.calls[0][0], 'click @id:tool3');
});

test('sensitive or unsafe toolbar descriptions cannot supply a choice', async () => {
  for (const description of ['Recovery code', 'Delete supplier', 'x'.repeat(121)]) {
    const s = supervised({ ...view(220, true), navigation: [{ ...icon, description }] });
    assert.deepEqual((await s.run()).clarification.options, []);
    assert.equal(s.calls.length, 0);
  }
});

function supplierDestination(view, expected = '@id:SupplierPanel') {
  const marker = expected.startsWith('@id:')
    ? { role: 'text', automationId: expected.slice(4), name: 'Supplier search', uniqueShortcutId: true }
    : { role: 'text', name: expected, uniqueShortcutName: true };
  return { ...view, shortcutFocus: 'stable', shortcutMatch: expected,
    controls: view.truncated ? view.controls : [marker, ...view.controls] };
}

const supplierPlan = {
  version: 'a'.repeat(64),
  script: 'shortcut F6 -> @id:SupplierPanel | activate-fill @id:SupplierQuery = synthetic-value | see Results',
};
function importedSearch(detail, plan = supplierPlan) {
  const s = supervised({ ...view(240, true), navigation: [adjacent], bindings: {}, shortcutStamp: '2'.repeat(64) },
    supplierDestination({ ...view(1), text: 'Directory', windowIdentity: 'e'.repeat(64), editsComplete: true,
      controls: [{ role: 'input', controlType: 'Edit', enabled: true, name: 'Supplier lookup', automationId: 'SupplierQuery' }] }));
  s.options.goal = 'Open supplier search and stop before typing';
  s.options.shortcuts = [];
  s.options.approvedNavigation = async target => {
    assert.equal(target, 'app:sample');
    return plan;
  };
  s.options.driver.lookup = async (selector, panel) => {
    assert.equal(panel, '@id:SupplierPanel');
    assert.equal(selector, '@id:SupplierQuery');
    return detail && { panelPresent: true, ...detail };
  };
  return s;
}

test('approved navigation needs confirmation and an enabled destination edit before recording', async () => {
  for (const detail of [null, { controlType: 'Button', enabled: true }, { controlType: 'Edit', enabled: false },
    { controlType: 'Edit', enabled: true, patterns: ['Value'], sensitive: true },
    { controlType: 'Edit', enabled: true, patterns: ['Value'] },
    { controlType: 'Edit', enabled: true, patterns: ['Value'], sensitive: false, name: 'Supplier lookup' }]) {
    const s = importedSearch(detail);
    const { clarification } = await s.run();
    assert.match(clarification.options[1], /Reviewed knowledge aaaaaaaa line 1.*SupplierQuery.*F6.*SupplierPanel/);
    assert.doesNotMatch(JSON.stringify(clarification), /synthetic-value/);
    const review = await s.run({ id: clarification.id, choice: 1 });
    assert.equal(s.calls.length, 0);
    const result = await s.run({ id: review.clarification.id, choice: 1, confirmKey: 'F6' });
    assert.equal(result.more, false);
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0][1].destinationInput, '@id:SupplierQuery');
    assert.deepEqual(s.steps, detail?.controlType === 'Edit' && detail.enabled && detail.sensitive === false
      ? ['shortcut F6 -> @id:SupplierPanel'] : []);
    assert.equal(s.history.length, s.steps.length);
  }
});

test('absent, unrelated, conflicting or revoked evidence leaves a live clarification without sending keys', async () => {
  for (const script of ['', supplierPlan.script.replaceAll('Supplier', 'Invoice'),
    supplierPlan.script.split('|')[0], supplierPlan.script + '\n' + supplierPlan.script.replaceAll('Supplier', 'Invoice')]) {
    const s = importedSearch(null, { ...supplierPlan, script });
    const { clarification } = await s.run();
    const retry = await s.run({ id: clarification.id, hint: 'No, wrong destination' });
    assert.deepEqual(retry.clarification.options, []);
    assert.equal(s.calls.length, 0);
  }
  const s = importedSearch(null);
  const { clarification } = await s.run();
  s.options.approvedNavigation = async () => undefined;
  const result = await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
  assert.ok(result.clarification);
  assert.equal(s.calls.length, 0);
});

test('non-actionable toolbar evidence supplies bounded context and never a click or key', async () => {
  const hint = { name: '', helpText: 'Supplier lookup', shortcutHint: 'F6' };
  const s = supervised({ ...view(225, true), navigation: [], bindings: {}, shortcutStamp: 'a'.repeat(64),
    navigationHints: [{ ...hint, description: 'Recovery code' }, ...Array(70).fill(hint)] });
  s.options.goal = 'Open supplier lookup';
  s.options.interpret = async ({ route, controls }) => {
    assert.deepEqual(controls, []);
    assert.equal(route.toolbarHints.length, 63);
    assert.equal(route.toolbarHints[0], 'Supplier lookup · F6');
    assert.deepEqual(route.shortcuts, []);
    return { selector: 'F6', answer: 'Review' };
  };
  const { clarification } = await s.run();
  assert.deepEqual(clarification.options, []);
  assert.ok((await s.run({ id: clarification.id, hint: '' })).clarification);
  assert.equal(s.calls.length, 0);
});

test('a conflicting tooltip vetoes an otherwise reviewed shortcut', async () => {
  const s = importedSearch(null);
  s.change({ ...view(260, true), navigation: [], bindings: {}, shortcutStamp: '2'.repeat(64),
    navigationHints: [{ name: '', enabled: false, role: 'text', selector: null, helpText: 'Invoice search (F6)' }] });
  assert.deepEqual((await s.run()).clarification.options, []);
  assert.equal(s.calls.length, 0);
});

test('shared domain words neither justify a shortcut nor suppress the matching fallback', async () => {
  for (const domain of ['SupplierInvoice', 'SupplierAddress']) {
    const s = importedSearch(null, { ...supplierPlan, script: supplierPlan.script.replaceAll('Supplier', domain) });
    s.options.goal = 'Open supplier address search and stop before input';
    s.change({ ...view(230, true), navigation: [{ ...adjacent, name: 'Supplier invoice search' }],
      bindings: {}, shortcutStamp: '2'.repeat(64) });
    const { clarification } = await s.run();
    assert.deepEqual(clarification.keys ?? [], domain === 'SupplierAddress' ? [null, 'F6'] : []);
    assert.equal(s.calls.length, 0);
  }
});

test('profile and edge mappings veto reuse of a shortcut outside their context', async () => {
  for (const prefix of ['edge: ', 'as demo: ', 'as demo: edge: ']) {
    const conflict = prefix + supplierPlan.script.replaceAll('Supplier', 'Invoice');
    for (const script of [supplierPlan.script + '\n' + conflict, conflict + '\n' + supplierPlan.script,
      prefix + supplierPlan.script]) {
      const s = importedSearch(null, { ...supplierPlan, script });
      assert.equal((await s.run()).clarification.keys, undefined);
      assert.equal(s.calls.length, 0);
    }
  }
});

test('search arrival and recorded clicks require the enabled destination edit itself', async () => {
  const menu = { ...searchMenu, name: 'Supplier address lookup' };
  const edit = { role: 'input', controlType: 'Edit', automationId: 'SupplierAddressQuery', enabled: true };
  for (const field of [edit, { ...edit, automationId: 'SupplierInvoiceQuery' },
    { ...edit, enabled: false }, { ...edit, sensitive: true }]) {
    const destination = { ...view(1), controls: [menu, field], text: menu.name };
    for (const click of [true, false]) {
      const s = supervised(click ? { ...view(1), controls: [menu] } : destination, destination);
      s.options.goal = 'Open supplier address search';
      s.options.interpret = async () => click ? { selector: menu.selector } : { evidence: menu.name };
      const recorded = [];
      s.options.observe = (_, step) => { if (step) recorded.push(step); };
      const result = await s.run();
      assert.equal(result.more, false);
      assert.equal(!!result.clarification, field !== edit);
      assert.deepEqual(s.steps, click && field === edit ? ['click ' + menu.selector] : []);
      assert.deepEqual(recorded, s.steps);
      assert.equal(s.history.length, s.steps.length);
    }
  }
});

test('non-actionable hints with a sensitive ID or veto never reach vision', async () => {
  const hint = { name: 'Directory', description: 'Supplier search', helpText: 'Supplier lookup' };
  const s = supervised({ ...view(240, true), navigation: [], navigationHints: [
    { ...hint, automationId: 'secretEntry' }, { ...hint, sensitive: true },
  ] });
  s.options.interpret = async ({ route }) => {
    assert.equal(route.toolbarHints, undefined);
    return {};
  };
  assert.deepEqual((await s.run()).clarification.options, []);
});

test('configured search shortcuts also require a matching purpose and destination input', async () => {
  for (const domain of ['Address query', 'Invoice query', 'Address', 'Invoice']) {
    const s = shortcutScenario(supplierDestination({ ...view(1), text: 'Supplier address panel',
      controls: [{ role: 'input', enabled: true, name: 'Supplier ' + domain }] }, 'Entry panel'));
    s.options.goal = 'Open supplier address search';
    s.options.shortcuts = [{ ...binding, label: 'Supplier address' },
      { key: 'F9', label: 'Supplier invoice', expected: 'Invoice panel' }];
    const { clarification } = await s.run();
    assert.deepEqual(clarification.keys, ['F8']);
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(result.more, false);
    assert.equal(s.steps.length, domain === 'Address query' ? 1 : 0);
    assert.equal(s.history.length, s.steps.length);
  }
});

test('a persistent search input cannot verify a different panel', async () => {
  const field = { role: 'input', controlType: 'Edit', automationId: 'SupplierQuery', enabled: true };
  const menu = { ...searchMenu, name: 'Supplier lookup' };
  const s = supervised({ ...view(1), controls: [menu, field] },
    { ...view(1), controls: [field], text: 'Invoices' });
  s.options.goal = 'Open supplier search';
  s.options.interpret = async () => ({ selector: menu.selector });
  assert.ok((await s.run()).clarification);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.steps, []);
  assert.deepEqual(s.history, []);
});

test('two-hop search commits both clicks and map edges together only on arrival', async () => {
  const tools = { ...target, name: 'Tools' };
  const menu = { ...searchMenu, name: 'Supplier lookup' };
  for (const [domain, returning] of [['Supplier', false], ['Invoice', false], ['Supplier', true]]) {
    const edit = { role: 'input', controlType: 'Edit', automationId: domain + 'Query', enabled: true };
    const s = supervised({ ...view(1), controls: returning ? [tools, edit] : [tools] });
    const map = sessionMap('windows');
    s.options.observe = map.observe;
    s.options.goal = 'Open supplier search';
    const screens = [{ ...view(1), controls: [menu] }, { ...view(1), controls: [
      { role: 'input', controlType: 'Edit', automationId: domain + 'Query', enabled: true },
    ] }];
    s.options.driver.step = async () => s.change(screens.shift());
    assert.equal((await s.run()).more, true);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
    assert.deepEqual(map.result.edges, []);
    s.options.interpret = async ({ route }) => {
      assert.deepEqual(route.path, ['Tools']);
      return { selector: menu.selector };
    };
    assert.equal((await s.run()).more, false);
    const selectors = domain === 'Supplier' && !returning ? [tools.selector, menu.selector] : [];
    assert.deepEqual(s.steps, selectors.map(selector => 'click ' + selector));
    assert.deepEqual(s.history.map(h => h.selector), selectors);
    assert.deepEqual(map.result.edges.map(e => e.label), selectors);
  }
});

test('a conflicting panel vetoes a matching reviewed edit', async () => {
  const s = importedSearch(null, { ...supplierPlan, script: supplierPlan.script.replace('SupplierPanel', 'InvoicePanel') });
  assert.equal((await s.run()).clarification.keys, undefined);
  assert.equal(s.calls.length, 0);
});

test('reviewed shortcuts reconcile unique enabled bindings and reject conflicts', async () => {
  for (const [binding, navigation, valid] of [
    [icon.selector, [icon], true], ['', [icon], false], [icon.selector, [icon, icon], false],
    [icon.selector, [{ ...icon, enabled: false }], false], [adjacent.selector, [adjacent], false],
  ]) {
    const s = importedSearch({ controlType: 'Edit', enabled: true, name: 'Supplier lookup', patterns: [], sensitive: false });
    s.change({ ...view(240, true), navigation, bindings: { F6: binding }, shortcutStamp: '2'.repeat(64) });
    const { clarification } = await s.run();
    assert.equal(!!clarification.keys, valid);
    if (valid) {
      await s.run({ id: clarification.id, choice: clarification.keys.indexOf('F6'), confirmKey: 'F6' });
      assert.equal(s.calls[0][1].binding, binding);
      assert.equal(s.steps.length, 1);
    } else assert.equal(s.calls.length, 0);
  }
});

test('reviewed shortcut stops if the binding changes during final validation', async () => {
  const s = importedSearch(null);
  const initial = { ...view(240, true), navigation: [icon], bindings: { F6: icon.selector },
    shortcutStamp: '2'.repeat(64) };
  s.change(initial);
  const { clarification } = await s.run();
  let reads = 0;
  s.options.driver.snapshot = async () => ++reads === 1 ? initial : { ...initial, bindings: { F6: '' } };
  const result = await s.run({ id: clarification.id, choice: clarification.keys.indexOf('F6'), confirmKey: 'F6' });
  assert.match(result.guidance, /binding changed/);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.steps, []);
});

test('reviewed panel cannot reuse a visible destination input', async () => {
  const s = importedSearch(null);
  s.change({ ...view(240, true), navigation: [adjacent], bindings: {}, shortcutStamp: '2'.repeat(64),
    controls: [{ role: 'input', automationId: 'SupplierQuery', enabled: true, controlType: 'Edit' }] });
  assert.equal((await s.run()).clarification.keys, undefined);
  assert.deepEqual(s.calls, []);
});

test('configured shortcuts respect conflicting live tooltips at review and dispatch', async () => {
  const initial = { ...view(240, true), navigation: [], bindings: {}, shortcutStamp: '2'.repeat(64) };
  const conflict = { ...initial, navigationHints: [{ name: '', helpText: 'Invoice search (F6)' }] };
  const s = supervised(conflict);
  s.options.goal = 'Open supplier lookup';
  s.options.shortcuts = [{ key: 'F6', label: 'Supplier lookup', expected: '@id:SupplierPanel' }];
  const blocked = await s.run();
  assert.deepEqual(blocked.clarification.options, []);
  s.change(initial);
  const { clarification } = await s.run({ id: blocked.clarification.id, hint: "Check again" });
  assert.deepEqual(clarification.keys, ['F6']);
  let reads = 0;
  s.options.driver.snapshot = async () => ++reads === 1 ? initial : conflict;
  await s.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
  assert.deepEqual(s.calls, []);
});

test('an unnamed binding cannot contradict the reviewed destination through its ID', async () => {
  for (const automationId of ['InvoiceSearch', 'SupplierSearch', 'tool3']) {
    const selector = '@id:' + automationId;
    const control = { ...target, controlType: 'CustomInvoke', name: '', automationId, selector };
    const s = importedSearch(null);
    s.change({ ...view(240, true), navigation: [control], bindings: { F6: selector }, shortcutStamp: '2'.repeat(64) });
    const { clarification } = await s.run();
    assert.equal(!!clarification.keys, automationId !== 'InvoiceSearch');
    assert.deepEqual(s.calls, []);
  }
});

test('a reordered edit outside the old inventory cannot establish a new destination', async () => {
  const menu = { ...searchMenu, name: 'Supplier lookup' };
  const edit = { role: 'input', controlType: 'Edit', automationId: 'SupplierQuery', enabled: true };
  for (const editsComplete of [undefined, false, true]) {
    const before = { ...view(201), navigation: [menu], editsComplete };
    const after = { ...before, controls: [edit, ...before.controls.slice(1)], text: 'Changed panel' };
    const s = supervised(before, after);
    const map = sessionMap('windows');
    const recorded = [];
    s.options.observe = (snapshot, step) => {
      if (step) recorded.push(step);
      map.observe(snapshot, step);
    };
    s.options.goal = 'Open supplier lookup';
    s.options.interpret = async () => ({ selector: menu.selector });
    const result = await s.run();
    assert.equal(s.calls.length, 1);
    assert.equal(!!result.clarification, !editsComplete);
    const count = editsComplete ? 1 : 0;
    assert.equal(s.steps.length, count);
    assert.equal(s.history.length, count);
    assert.deepEqual(recorded, s.steps);
    assert.deepEqual(map.result.edges, []);
  }
});

test('adjacent supplier edits cannot verify a supplier search by click or configured key', async () => {
  const menu = { ...searchMenu, name: 'Supplier search' };
  for (const automationId of ['SupplierInvoiceQuery', 'SupplierAddress', 'Supplier', 'SupplierEdit', '']) {
    for (const key of [false, true]) {
      const after = { ...view(1), text: 'New panel', controls: [
        { role: 'input', controlType: 'Edit', automationId, name: 'Supplier', enabled: true },
      ] };
      const s = key ? shortcutScenario(supplierDestination(after)) : supervised({ ...view(1), controls: [menu] }, after);
      s.options.goal = 'Open supplier search';
      if (!key) s.options.interpret = async () => ({ selector: menu.selector });
      s.options.shortcuts = [{ ...binding, label: 'Supplier lookup', expected: '@id:SupplierPanel' }];
      const map = sessionMap('windows');
      s.options.observe = map.observe;
      let result = await s.run();
      if (key) result = await s.run({ id: result.clarification.id, choice: 0, confirmKey: 'F8' });
      assert.equal(s.calls.length, 1);
      if (key) assert.equal(result.pendingShortcut, '@id:SupplierPanel');
      else assert.ok(result.clarification);
      assert.deepEqual(s.steps, []);
      assert.deepEqual(s.history, []);
      assert.deepEqual(map.result.edges, []);
    }
  }
});

test('conflicting toolbar fields independently veto review and dispatch', async () => {
  for (const configured of [true, false]) {
    for (const field of ['name', 'description', 'helpText']) {
      const s = importedSearch(null);
      if (configured) s.options.shortcuts = [{
        key: 'F6', binding: icon.selector, label: 'Supplier search', expected: '@id:SupplierPanel',
      }];
      const initial = { ...view(240, true), navigation: [icon], bindings: { F6: icon.selector },
        shortcutStamp: '2'.repeat(64) };
      const conflict = { ...initial, navigation: [{ ...icon, [field]: 'Invoice search' }] };
      s.change(conflict);
      const blocked = await s.run();
      assert.equal(blocked.clarification.keys, undefined);
      s.change(initial);
      const { clarification } = await s.run({ id: blocked.clarification.id, hint: 'Review again' });
      assert.deepEqual(clarification.keys, [null, 'F6']);
      let scans = 0;
      s.options.driver.snapshot = async () => ++scans === 1 ? initial : conflict;
      await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
      assert.deepEqual(s.calls, []);
    }
  }
});

test('rejecting an unbound icon also excludes equivalent reviewed shortcuts on subsequent turns', async () => {
  for (const shortcutHint of ['F6', undefined]) {
    const s = importedSearch(null);
    s.change({ ...view(240, true), navigation: [{ ...icon, shortcutHint }],
      bindings: {}, shortcutStamp: '2'.repeat(64) });
    s.options.interpret = async () => ({ selector: icon.selector, answer: 'Review' });
    const first = await s.run();
    assert.equal(first.clarification.options.length, 1);
    const second = await s.run({ id: first.clarification.id, hint: 'Wrong action' });
    assert.deepEqual(second.clarification.options, []);
    const third = await s.run({ id: second.clarification.id, hint: 'Check again' });
    assert.deepEqual(third.clarification.options, []);
    assert.deepEqual(s.calls, []);
  }
});

test('configured non-search navigation preserves a live reports shortcut', async () => {
  const s = supervised({ ...view(240, true), navigation: [target], bindings: { F8: target.selector },
    shortcutStamp: '8'.repeat(64) }, { ...view(1), text: 'Reports panel', candidates: 1, shortcutFocus: 'stable',
      shortcutMatch: 'Reports panel', controls: [{ role: 'text', name: 'Reports panel', uniqueShortcutName: true }] });
  s.options.goal = 'Navigate to the reports page';
  s.options.shortcuts = [{ key: 'F8', label: 'Reports', expected: 'Reports panel', binding: target.selector }];
  s.options.interpret = async () => ({ answer: 'Review' });
  const { clarification } = await s.run();
  assert.deepEqual(clarification.keys, [null, 'F8']);
  await s.run({ id: clarification.id, choice: 1, confirmKey: 'F8' });
  assert.deepEqual(s.steps, ['shortcut F8 -> Reports panel']);
});

test('a configured key rechecks the ordinary button inventory without a navigation index', async () => {
  const button = { ...icon, name: 'Invoice search' };
  const s = supervised({ ...view(1), controls: [button], bindings: { F6: button.selector },
    shortcutStamp: '2'.repeat(64) });
  s.options.goal = 'Open supplier search';
  s.options.shortcuts = [{ key: 'F6', binding: button.selector, label: 'Supplier lookup', expected: 'Supplier panel' }];
  assert.equal((await s.run()).clarification.keys, undefined);
  assert.deepEqual(s.calls, []);
});

test('a reviewed edit ID cannot override a contradictory visible field label', async () => {
  const s = importedSearch({ controlType: 'Edit', enabled: true, name: 'Supplier lookup', sensitive: false, patterns: [] });
  const { clarification } = await s.run();
  s.options.driver.step = async () => {
    s.change(supplierDestination({ ...view(1), text: 'New panel', controls: [
      { role: 'input', controlType: 'Edit', enabled: true, automationId: 'SupplierQuery', name: 'Invoice search' },
    ] }));
    return verifiedShortcut();
  };
  const result = await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
  assert.match(result.guidance, /could not be verified/);
  assert.deepEqual(s.steps, []);
  assert.deepEqual(s.history, []);
});

test('reviewed arrivals outside an unchanged inventory require consistent lookup evidence', async () => {
  for (const [name, accepted] of [['Supplier lookup', true], ['', true], ['Invoice lookup', false],
    ['Supplier address', false], ['Password', false], [undefined, false]]) {
    const s = importedSearch({ controlType: 'Edit', enabled: true, name, patterns: ['Value'], sensitive: false });
    const initial = await s.options.driver.snapshot();
    const arrival = supplierDestination(initial);
    s.options.driver.snapshot = async () => s.calls.length ? arrival : initial;
    const observations = [];
    s.options.observe = (...args) => observations.push(args);
    const { clarification } = await s.run();
    const result = await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
    assert.equal(s.calls.length, 1);
    assert.equal(result.more, false);
    assert.match(result.guidance, accepted ? /Verified the destination/ : /could not be verified/);
    assert.deepEqual(s.steps, accepted ? ['shortcut F6 -> @id:SupplierPanel'] : []);
    assert.equal(s.history.length, s.steps.length);
    assert.deepEqual(observations, [[initial], [initial], ...s.steps.map(step => [arrival, step])]);
  }
});

test('legacy inspections cannot offer or dispatch reviewed shortcuts', async () => {
  for (const downgrade of [false, true]) {
    const s = importedSearch(null);
    const initial = await s.options.driver.snapshot();
    const legacy = { ...initial, verifiesDestinationInput: undefined, editsComplete: undefined };
    if (!downgrade) s.change(legacy);
    const { clarification } = await s.run();
    if (downgrade) {
      let reads = 0;
      s.options.driver.snapshot = async () => ++reads === 1 ? initial : legacy;
      await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
    } else assert.equal(clarification.keys, undefined);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.steps, []);
  }
});

test('ordered qualifiers, short codes and workflow numbers distinguish plans, proposed clicks and destination edits', async () => {
  for (const [requested, wrong] of [['Tier A', 'Tier'], ['Tier', 'Tier A'], ['US Supplier', 'UK Supplier'], ['IN Supplier', 'ME Supplier'], ['Supplier 12', 'Supplier 2'],
    ['Shipments', 'Shipments Data'], ['Shipments', 'Shipments Text'],
    ['Shipments', 'Open Shipments'], ['Open Shipments', 'Shipments'],
    ['Shipments', 'Shipments Entry'], ['Entry Shipments', 'Shipments'],
    ['Transit Stop', 'Transit'], ['Transit Before', 'Transit'], ['Transit Without', 'Transit'],
    ['Supplier', 'Supplier Item'], ['Supplier', 'Supplier Directory'], ['Supplier Item', 'Item Supplier']]) {
    const goal = 'Open the ' + requested + ' search' + (requested.startsWith('Transit ') ? ' and stop before typing' : '');
    for (const domain of [requested, wrong]) {
      const id = domain.replaceAll(' ', '');
      const plan = { ...supplierPlan, script: supplierPlan.script.replaceAll('Supplier', id) };
      const review = importedSearch(null, plan);
      review.options.goal = goal;
      assert.equal(!!(await review.run()).clarification.keys, domain === requested);
      assert.deepEqual(review.calls, []);

      const menu = { ...searchMenu, name: domain + ' search' };
      const click = supervised({ ...view(1), controls: [menu] });
      click.options.goal = goal;
      click.options.interpret = async () => ({ selector: menu.selector });
      await click.run();
      assert.equal(click.calls.length, domain === requested ? 1 : 0);

      const correct = { ...searchMenu, name: requested + ' search' };
      const arrival = supervised({ ...view(1), controls: [correct] }, { ...view(1), controls: [
        { role: 'input', controlType: 'Edit', enabled: true, automationId: id + 'Query' },
      ] });
      arrival.options.goal = goal;
      arrival.options.interpret = async () => ({ selector: correct.selector });
      await arrival.run();
      assert.equal(arrival.steps.length, domain === requested ? 1 : 0);
      assert.equal(arrival.history.length, arrival.steps.length);
    }
  }
});

test('a name-only toolbar hint vetoes a reviewed key before review and on confirmation', async () => {
  const initial = { ...view(250, true), navigation: [], bindings: {}, shortcutStamp: '2'.repeat(64) };
  const hint = { name: 'Parcel lookup (F6)', role: 'text', controlType: 'NavigationHint',
    automationId: '', enabled: false, selector: null };
  const conflict = { ...initial, navigationHints: [hint] };
  const s = importedSearch(null);
  s.change(conflict);
  s.options.interpret = async ({ route }) => {
    assert.deepEqual(route.toolbarHints, [hint.name]);
    return { answer: 'Review' };
  };
  const blocked = await s.run();
  assert.deepEqual(blocked.clarification.options, []);
  s.change(initial);
  s.options.interpret = async () => ({ answer: 'Review' });
  const { clarification } = await s.run({ id: blocked.clarification.id, hint: 'Review' });
  assert.deepEqual(clarification.keys, ['F6']);
  let scans = 0;
  s.options.driver.snapshot = async () => ++scans === 1 ? initial : conflict;
  await s.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
  assert.deepEqual(s.calls, []);
});

test('read-only browse and find goals record navigation and accept visible page evidence', async () => {
  for (const goal of ['Browse the reports page', 'Find the reports page']) {
    const s = supervised(view(1), { ...view(1), text: 'Monthly reports', controls: [] });
    s.options.goal = goal;
    assert.equal((await s.run()).more, true);
    assert.deepEqual(s.steps, ['click ' + target.selector]);
    assert.equal(s.history.length, 1);
    s.options.interpret = async () => ({ evidence: 'Monthly reports' });
    const result = await s.run();
    assert.equal(result.more, false);
    assert.match(result.guidance, /Possible destination/);
  }
});

test('explicit lookup and find-field goals still require a destination edit', async () => {
  for (const goal of ['Browse supplier lookup', 'Find the supplier query field']) {
    const s = supervised({ ...view(1), controls: [{ ...searchMenu, name: 'Supplier lookup' }] },
      { ...view(1), text: 'Supplier lookup', controls: [] });
    s.options.goal = goal;
    s.options.interpret = async () => ({ selector: searchMenu.selector });
    assert.ok((await s.run()).clarification);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
  }
});

test('conflicting search identities require review and text corrections exclude the proposal across turns', async () => {
  for (const name of ['Supplier search', 'Invoice search']) {
    const button = { ...target, name, controlType: 'Button', automationId: 'InvoiceSearch', selector: '@id:InvoiceSearch' };
    const s = supervised({ ...view(1), controls: [button, target] });
    s.options.goal = 'Open supplier search';
    const prompts = [];
    s.options.interpret = async ({ controls }) => {
      prompts.push(controls.map(c => c.selector));
      return { selector: button.selector };
    };
    let { clarification } = await s.run();
    assert.equal(clarification.options.length, 2);
    for (const hint of ['Choose supplier lookup over invoice search', 'Try again']) {
      ({ clarification } = await s.run({ id: clarification.id, hint }));
      assert.deepEqual(prompts.at(-1), [target.selector]);
      assert.deepEqual(clarification.options, ['Reports · @id:reports']);
    }
    assert.deepEqual(s.calls, []);
  }
});

test('a directory qualifier in a bound description vetoes a generic search shortcut', async () => {
  const s = importedSearch(null);
  s.change({ ...view(240, true), navigation: [{ ...icon, description: 'Supplier directory' }],
    bindings: { F6: icon.selector }, shortcutStamp: '2'.repeat(64) });
  assert.equal((await s.run()).clarification.keys, undefined);
  assert.deepEqual(s.calls, []);
});

test('rejecting a conflicting click retains a distinct reviewed destination', async () => {
  const s = importedSearch({ controlType: 'Edit', enabled: true, sensitive: false, name: 'Supplier query' });
  const button = { ...adjacent, name: 'Supplier search', automationId: 'InvoiceSearch',
    controlType: 'Button', selector: '@id:InvoiceSearch' };
  s.change({ ...view(230, true), navigation: [button], bindings: {}, shortcutStamp: '2'.repeat(64) });
  s.options.interpret = async () => ({ selector: button.selector });
  const first = await s.run();
  const { clarification } = await s.run({ id: first.clarification.id, hint: 'Use the supplier lookup instead' });
  assert.deepEqual(clarification.keys, ['F6']);
  assert.deepEqual(s.calls, []);
  await s.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
  assert.deepEqual(s.steps, ['shortcut F6 -> @id:SupplierPanel']);
});

test('earlier panel scans cannot verify an edit after the panel disappears', async () => {
  for (const panelPresent of [false, undefined]) {
    const s = importedSearch({ panelPresent, controlType: 'Edit', enabled: true, sensitive: false, name: 'Supplier query' });
    const { clarification } = await s.run();
    const result = await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
    assert.match(result.guidance, /could not be verified/);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
  }
});

test('reviewed data entry is never offered as a lookup, even with an enabled unnamed edit', async () => {
  for (const panel of ['ParcelForm', 'ParcelSearchPanel']) {
    for (const input of ['ParcelText', 'ParcelField']) {
      const s = importedSearch(null, { ...supplierPlan,
        script: 'shortcut F6 -> @id:' + panel + ' | fill @id:' + input + ' = sample' });
      s.options.goal = 'Open parcel lookup';
      s.options.driver.lookup = async () => ({
        panelPresent: true, controlType: 'Edit', name: '', enabled: true, sensitive: false,
      });
      const { clarification } = await s.run();
      assert.equal(clarification.keys, undefined);
      await assert.rejects(s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' }), /Choose a verified navigation option/);
      assert.deepEqual(s.calls, []);
      assert.deepEqual(s.steps, []);
    }
  }
});

test('two-word lookup on an unrelated menu waits for review and stays excluded after correction', async () => {
  const menu = { ...target, name: 'Look up shipments', automationId: 'tool7', selector: '@id:tool7' };
  const s = supervised({ ...view(1), controls: [menu, target] });
  s.options.goal = 'Open parcel lookup';
  s.options.interpret = async () => ({ selector: menu.selector });
  const { clarification } = await s.run();
  assert.deepEqual(s.calls, []);
  assert.equal(clarification.options.length, 2);
  const corrected = await s.run({ id: clarification.id, hint: 'Choose parcels rather than shipments' });
  assert.deepEqual(corrected.clarification.options, ['Reports · @id:reports']);
  assert.deepEqual(s.calls, []);
});

test('oversized or omitted toolbar evidence blocks shortcut review and dispatch', async () => {
  const initial = { ...view(250, true), navigation: [], bindings: {}, shortcutStamp: '2'.repeat(64) };
  const long = 'x'.repeat(121) + ' Parcel lookup (F6)';
  for (const metadata of [{ helpText: long }, { description: long }, { name: long }, null]) {
    const blocked = metadata ? { ...initial, navigationHints: [{ role: 'text', enabled: false,
      controlType: 'NavigationHint', name: '', ...metadata }] } : { ...initial, shortcutStamp: null };
    const s = importedSearch(null);
    s.change(blocked);
    assert.deepEqual((await s.run()).clarification.options, []);
    const live = importedSearch(null);
    live.change(initial);
    const { clarification } = await live.run();
    assert.deepEqual(clarification.keys, ['F6']);
    let scans = 0;
    live.options.driver.snapshot = async () => ++scans === 1 ? initial : blocked;
    await live.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
    assert.deepEqual(live.calls, []);
    assert.deepEqual(live.steps, []);
  }
});

test('a disabled key caption retains a conflicting toolbar ID through final review', async () => {
  const initial = { ...view(250, true), navigation: [], bindings: {}, shortcutStamp: '2'.repeat(64) };
  const conflict = { ...initial, navigationHints: [{ role: 'text', enabled: false, selector: null,
    controlType: 'NavigationHint', name: '', automationId: 'F6', helpText: 'Freight lookup' }] };
  const blocked = importedSearch(null);
  blocked.change(conflict);
  assert.deepEqual((await blocked.run()).clarification.options, []);
  assert.deepEqual(blocked.calls, []);
  const s = importedSearch(null);
  s.change(initial);
  const { clarification } = await s.run();
  assert.deepEqual(clarification.keys, ['F6']);
  let scans = 0;
  s.options.driver.snapshot = async () => ++scans === 1 ? initial : conflict;
  await s.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
  assert.deepEqual(s.calls, []);
});

test('a Stock search never selects the adjacent StockIn workflow', async () => {
  const stockIn = { ...target, name: 'Stock In search', automationId: 'StockInPanel',
    selector: '@id:StockInPanel', controlType: 'Button' };
  const s = supervised({ ...view(1), controls: [stockIn, target] });
  s.options.goal = 'Open stock search and stop before typing';
  s.options.interpret = async ({ controls }) => {
    assert.deepEqual(controls.map(control => control.selector), [stockIn.selector, target.selector]);
    return { selector: stockIn.selector };
  };
  const result = await s.run();
  assert.match(result.guidance, /Confirm this navigation control/);
  assert.deepEqual(s.calls, []);
});

test('dense clicks and configured keys require a new edit even beyond the main inventory', async () => {
  const menu = { ...searchMenu, name: 'Supplier search' };
  const edit = { role: 'input', controlType: 'Edit', name: '', automationId: 'SupplierQuery', enabled: true };
  const other = { ...edit, automationId: 'FreightQuery' };
  for (const key of [false, true]) {
    for (const existing of [false, true]) {
      const after = { ...view(250, true), editsComplete: false, extraEdits: [other, edit] };
      const s = key ? shortcutScenario(supplierDestination(after)) : supervised(null, after);
      s.change({ ...(key ? s.initial : { ...view(250, true), navigation: [menu] }),
        editsComplete: false, extraEdits: existing ? [edit, other] : [other] });
      s.options.goal = 'Open supplier search';
      s.options.shortcuts = [{ ...binding, label: 'Supplier lookup', expected: '@id:SupplierPanel' }];
      if (!key) s.options.interpret = async () => ({ selector: menu.selector });
      let result = await s.run();
      if (key) result = await s.run({ id: result.clarification.id, choice: 0, confirmKey: 'F8' });
      assert.equal(s.calls.length, 1);
      assert.equal(!!(key ? result.pendingShortcut : result.clarification), existing);
      assert.equal(s.steps.length, existing ? 0 : 1);
      assert.equal(s.history.length, s.steps.length);
    }
  }
});

test('a leading stop command remains unavailable even for a similarly named lookup', async () => {
  const command = { ...searchMenu, name: 'Stop transit search' };
  const s = supervised({ ...view(1), controls: [command] });
  s.options.goal = 'Open stop transit search';
  s.options.interpret = async () => ({ selector: command.selector });
  const result = await s.run();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(result.clarification.options, []);
});

test('an off-inventory edit moving into the first 200 controls does not prove arrival', async () => {
  const menu = { ...searchMenu, name: 'Supplier search' };
  const edit = { role: 'input', controlType: 'Edit', name: '', automationId: 'SupplierQuery', enabled: true };
  const before = { ...view(250), editsComplete: false, navigation: [menu], extraEdits: [edit] };
  const after = { ...view(250), editsComplete: true, controls: [edit, ...before.controls.slice(1)] };
  const s = supervised(before, after);
  s.options.goal = 'Open supplier lookup';
  s.options.interpret = async () => ({ selector: menu.selector });
  assert.ok((await s.run()).clarification);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.steps, []);
  assert.deepEqual(s.history, []);
});

test('a unique icon name remains the exact click selector when a tooltip supplies the destination', async () => {
  const button = { ...icon, controlType: 'Button', automationId: '', selector: icon.name };
  const s = supervised({ ...view(240), editsComplete: true, navigation: [button] }, { ...view(1), controls: [
    { role: 'input', controlType: 'Edit', automationId: 'SupplierQuery', enabled: true },
  ] });
  s.options.goal = 'Open supplier lookup';
  s.options.interpret = async () => ({ selector: button.selector });
  const { clarification } = await s.run();
  assert.match(clarification.options[0], /Supplier lookup.*Supplier search/);
  assert.deepEqual(s.calls, []);
  await s.run({ id: clarification.id, choice: 0 });
  assert.deepEqual(s.steps, ['click ' + button.name]);
  assert.equal(s.calls[0][0], s.steps[0]);

  const conflict = importedSearch(null);
  conflict.change({ ...view(240), navigation: [{ ...button, description: 'Freight lookup' }],
    bindings: {}, shortcutStamp: '2'.repeat(64) });
  conflict.options.interpret = s.options.interpret;
  const review = await conflict.run();
  assert.match(review.clarification.options[0], /Freight lookup/);
  assert.equal(review.clarification.keys, undefined);
  assert.deepEqual(conflict.calls, []);
});

test('an overflow button tooltip vetoes an imported key before review and on revalidation', async () => {
  const initial = { ...view(513), coverageReasons: ['inventoryLimit', 'navigationLimit'],
    navigation: Array.from({ length: 512 }, (_, i) => ({ ...target, name: '', controlType: 'Button',
      automationId: 'btn' + i, selector: '@id:btn' + i })), bindings: {}, shortcutStamp: '2'.repeat(64) };
  const conflict = { ...initial, navigationHints: [{ role: 'text', enabled: false, selector: null,
    controlType: 'NavigationHint', name: '', automationId: 'tool513', helpText: 'Freight lookup (F6)' }] };
  const s = importedSearch(null);
  s.change(conflict);
  assert.deepEqual((await s.run()).clarification.options, []);
  const review = importedSearch(null);
  review.change(initial);
  const { clarification } = await review.run();
  assert.deepEqual(clarification.keys, ['F6']);
  let scans = 0;
  review.options.driver.snapshot = async () => ++scans === 1 ? initial : conflict;
  await review.run({ id: clarification.id, choice: 0, confirmKey: 'F6' });
  assert.deepEqual(review.calls, []);
});

test('a disabled matching tooltip or a conflicting small-window button vetoes review and dispatch', async () => {
  const initial = { ...view(1), controls: [], navigationStamp: '1'.repeat(64), bindings: {}, shortcutStamp: '2'.repeat(64) };
  const hint = { role: 'text', name: '', automationId: 'tool4', selector: null,
    enabled: false, controlType: 'NavigationHint', helpText: 'Supplier lookup (F6)' };
  const icon = { ...target, name: '★', controlType: 'Button', automationId: 'tool5', selector: '@id:tool5' };
  for (const conflict of [
    { ...initial, navigation: [], navigationHints: [hint] },
    ...['Button', 'MenuItem', 'TabItem', 'TreeItem', 'Hyperlink'].map(controlType => {
      const item = { ...icon, controlType, menuBarItem: controlType === 'MenuItem' };
      return { ...initial, controls: [item], navigation: [{ ...item, helpText: 'Freight lookup (F6)' }] };
    }),
  ]) {
    const s = importedSearch(null);
    s.change(conflict);
    assert.equal((await s.run()).clarification.keys, undefined);
    assert.deepEqual(s.calls, []);
    const review = importedSearch(null);
    const clear = conflict.navigationHints
      ? { ...conflict, navigationHints: [{ ...hint, enabled: true }] }
      : { ...conflict, navigation: [{ ...conflict.navigation[0], helpText: 'Freight lookup' }] };
    review.change(clear);
    const { clarification } = await review.run();
    const choice = clarification.keys.indexOf('F6');
    assert.ok(choice >= 0);
    let scans = 0;
    review.options.driver.snapshot = async () => ++scans === 1 ? clear : conflict;
    await review.run({ id: clarification.id, choice, confirmKey: 'F6' });
    assert.equal(scans, 2);
    assert.deepEqual(review.calls, []);
  }
});

test('an unrelated query menu requires confirmation and stays excluded after correction', async () => {
  const menu = { ...target, name: 'Freight query', automationId: 'tool8', selector: '@id:tool8' };
  const s = supervised({ ...view(1), controls: [menu, target] });
  s.options.goal = 'Open supplier lookup';
  s.options.interpret = async () => ({ selector: menu.selector });
  const { clarification } = await s.run();
  assert.deepEqual(s.calls, []);
  assert.equal(clarification.options.length, 2);
  const corrected = await s.run({ id: clarification.id, hint: 'Choose suppliers' });
  assert.deepEqual(corrected.clarification.options, ['Reports · @id:reports']);
  assert.deepEqual(s.calls, []);
});

test('clicks and configured keys cannot learn a search edit appearing only on the second inspection', async () => {
  const edit = { role: 'input', controlType: 'Edit', name: '', automationId: 'SupplierQuery', enabled: true };
  const first = { ...view(250, true), editsComplete: false, extraEdits: [{ ...edit, automationId: 'Other' }] };
  for (const key of [false, true]) {
    const s = key ? shortcutScenario(first) : supervised({ ...view(250, true), editsComplete: true,
      navigation: [{ ...searchMenu, name: 'Supplier search' }] }, first);
    s.options.goal = 'Open supplier search';
    s.options.shortcuts = [{ ...binding, label: 'Supplier lookup', expected: '@id:SupplierPanel' }];
    if (!key) s.options.interpret = async () => ({ selector: searchMenu.selector });
    const snapshot = s.options.driver.snapshot;
    let scans = 0;
    s.options.driver.snapshot = async pinned => {
      if (!s.calls.length) return snapshot();
      if (!key && pinned === false) return first; // ownership reacquisition only
      assert.equal(pinned, true);
      const current = ++scans === 1 ? first : { ...first, extraEdits: [...first.extraEdits, edit] };
      return key ? supplierDestination(current) : current;
    };
    const reply = key ? { id: (await s.run()).clarification.id, choice: 0, confirmKey: 'F8' } : undefined;
    if (key) {
      const held = await s.run(reply);
      assert.match(held.guidance, /Unstable result/);
      assert.equal(held.pendingShortcut, '@id:SupplierPanel');
    } else await assert.rejects(s.run(reply), /Unstable result/);
    assert.equal(scans, 2);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
  }
});

test('a late paired lookup cannot override stable evidence of a missing reviewed edit', async () => {
  for (const inventory of [{ editsComplete: true }, { editsComplete: false, extraEdits: [
    { role: 'input', controlType: 'Edit', enabled: true, automationId: 'OtherQuery' },
  ] }]) {
    const s = importedSearch({ controlType: 'Edit', enabled: true, sensitive: false, name: 'Supplier query' });
    const { clarification } = await s.run();
    const step = s.options.driver.step;
    s.options.driver.step = async (...args) => {
      const result = await step(...args);
      s.change(supplierDestination({ ...view(1), controls: [], ...inventory }));
      return result;
    };
    const result = await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
    assert.match(result.guidance, /could not be verified/);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
  }
});

test('a missing first paired lookup cannot establish a stable off-inventory arrival', async () => {
  const s = importedSearch({ controlType: 'Edit', enabled: true, sensitive: false, name: 'Supplier query' });
  const initial = await s.options.driver.snapshot();
  s.options.driver.snapshot = async () => s.calls.length ? supplierDestination(initial) : initial;
  const lookup = s.options.driver.lookup;
  let reads = 0;
  s.options.driver.lookup = async (...args) => ++reads === 1 ? null : lookup(...args);
  const { clarification } = await s.run();
  await s.run({ id: clarification.id, choice: 1, confirmKey: 'F6' });
  assert.equal(reads, 2);
  assert.deepEqual(s.steps, []);
  assert.deepEqual(s.history, []);
});

test('name-only lookup actions survive the inventory cutoff without a descriptive ID', async () => {
  for (const controlType of ['Button', 'CustomInvoke']) {
    for (const name of ['Shipment lookup', 'Find shipment', 'Shipment query']) {
      const action = { ...target, controlType, name, automationId: 'tool7', selector: '@id:tool7' };
      const s = supervised({ ...view(230), navigation: [action] });
      s.options.goal = 'Open shipment lookup';
      s.options.interpret = async ({ controls }) => {
        assert.deepEqual(controls.map(c => c.selector), [action.selector]);
        return { answer: 'Review' };
      };
      assert.ok((await s.run()).clarification.options.some(label => label.includes(name)));
      assert.deepEqual(s.calls, []);
    }
  }
});

test('search clicks reacquire an owned dialog or selected group before both pinned inspections', async () => {
  for (const dialog of [true, false]) {
    const action = { ...searchMenu, controlType: 'Button', name: 'Region search' };
    const destination = { ...view(1), windowToken: dialog ? '2' : '1',
      windowIdentity: dialog ? 'd'.repeat(64) : view(1).windowIdentity,
      controls: [{ role: 'input', controlType: 'Edit', name: 'Region query', enabled: true }] };
    const s = supervised({ ...view(1), controls: [action] }, destination);
    s.options.goal = 'Open region search';
    s.options.interpret = async () => ({ selector: action.selector });
    const snapshot = s.options.driver.snapshot;
    const reads = [];
    s.options.driver.snapshot = async pinned => {
      if (!s.calls.length) return snapshot();
      reads.push(pinned);
      if (!pinned) return { ...destination, controls: [] };
      assert.equal(reads[0], false);
      return snapshot();
    };
    await s.run();
    assert.deepEqual(reads, [false, true, true]);
    assert.deepEqual(s.steps, ['click ' + action.selector]);
  }
});

test('unsafe, conflicting and oversized descriptions cannot activate indexed navigation actions', async () => {
  for (const controlType of ['MenuItem', 'TabItem', 'TreeItem', 'Hyperlink', 'Button', 'CustomInvoke']) {
    for (const fields of [{ description: 'Delete region' }, { helpText: 'Warehouse lookup' },
      { description: 'x'.repeat(100), helpText: 'y'.repeat(90) }]) {
      const action = { ...searchMenu, name: 'Region search', controlType, ...fields };
      const s = supervised({ ...view(240), navigation: [action] });
      s.options.goal = 'Open region search';
      s.options.interpret = async () => ({ selector: action.selector });
      const { clarification } = await s.run();
      if (fields.helpText === 'Warehouse lookup') {
        assert.match(clarification.options[0], /Warehouse lookup/);
        await s.run({ id: clarification.id, choice: 0 });
      } else assert.deepEqual(clarification.options, []);
      assert.deepEqual(s.calls, []);
    }
  }
});

test('Windows search buttons do not expand web, Electron or macOS exploration', async () => {
  for (const kind of ['web', 'electron', 'macos']) {
    const controls = ['Find', 'Browse', 'Lookup', 'Query', 'Reports'].map(name =>
      ({ role: 'button', controlType: 'button', name }));
    const s = supervised({ controls, text: 'Start' });
    s.options.kind = kind;
    s.options.interpret = async ({ controls }) => {
      assert.deepEqual(controls.map(c => c.name), ['Browse', 'Reports']);
      return { selector: 'Find' };
    };
    await s.run();
    assert.deepEqual(s.calls, []);
  }
});

test('search acquisition cannot learn a transition if the group changes or a different window is inspected', async () => {
  for (const groupChanged of [true, false]) {
    const action = { ...searchMenu, controlType: 'Button', name: 'Region search' };
    const s = supervised({ ...view(1), controls: [action] });
    s.options.goal = 'Open region search';
    s.options.interpret = async () => ({ selector: action.selector });
    const snapshot = s.options.driver.snapshot;
    s.options.driver.snapshot = async pinned => {
      if (!s.calls.length) return snapshot();
      if (groupChanged) throw Error('Window group changed');
      return { ...view(1), windowToken: pinned ? '3' : '2',
        controls: [{ role: 'input', controlType: 'Edit', name: 'Region query', enabled: true }] };
    };
    await assert.rejects(s.run(), groupChanged ? /Window group changed/ : /Window changed after navigation/);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
  }
});

test('invalid raw action names cannot be replaced by benign tooltip or ID evidence', async () => {
  for (const controlType of ['Button', 'CustomInvoke']) {
    for (const name of ['Erase | archive', 'Remove {archive}', 'Delete\narchive', 'Delete ' + 'x'.repeat(180)]) {
      const action = { ...icon, controlType, name };
      const s = supervised({ ...view(240), navigation: [action] });
      s.options.goal = 'Open supplier search';
      s.options.interpret = async ({ controls }) => {
        assert.deepEqual(controls, []);
        return { selector: action.selector };
      };
      assert.deepEqual((await s.run()).clarification.options, []);
      assert.deepEqual(s.calls, []);
    }
  }
});

test('menu shortcut parent evidence must agree at proposal and dispatch', async () => {
  const entry = { ...target, name: 'F4 Search depot', controlType: 'MenuShortcut',
    automationId: 'itemDepot', selector: '@id:itemDepot', helpText: 'Search depot (F4)' };
  const initial = { ...view(230, true), navigation: [entry] };
  for (const conflict of [{ helpText: 'Search shipment (F4)' }, { description: 'Search shipment' },
    { shortcutHint: 'F5' }]) {
    const changed = { ...initial, navigation: [{ ...entry, ...conflict }] };
    const s = supervised(changed);
    s.options.goal = 'Open depot search';
    s.options.interpret = async () => ({ selector: entry.selector });
    assert.deepEqual((await s.run()).clarification.options, []);
    assert.deepEqual(s.calls, []);
    const fresh = supervised(initial);
    fresh.options.goal = s.options.goal;
    fresh.options.interpret = async ({ controls }) => {
      assert.deepEqual(controls.map(c => c.selector), [entry.selector]);
      fresh.change(changed);
      return { selector: entry.selector };
    };
    await fresh.run();
    assert.deepEqual(fresh.calls, []);
  }
});

test('the next Explore iteration cannot repeat a confirmed key through a menu selector', async () => {
  const entry = { ...target, controlType: 'MenuShortcut', name: 'F8 Reports',
    automationId: 'groupReports', selector: '@id:groupReports' };
  const other = { ...entry, name: 'F9 Browse', automationId: 'groupBrowse', selector: '@id:groupBrowse' };
  const s = shortcutScenario({
    ...view(1, true), shortcutFocus: 'stable', shortcutMatch: binding.expected,
    text: binding.expected, controls: [{ role: 'text', name: binding.expected, uniqueShortcutName: true }], navigation: [entry, other],
  });
  const { clarification } = await s.run();
  assert.equal((await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' })).more, true);
  let offered;
  s.options.interpret = async ({ controls }) => {
    offered = controls;
    return { answer: 'Open reports', selector: entry.selector };
  };
  await s.run();
  assert.deepEqual(s.calls.map(([step]) => step), ['shortcut F8 -> Entry panel']);
  assert.deepEqual(s.steps, ['shortcut F8 -> Entry panel']);
  assert.deepEqual(offered, [other]);
});

test('Explore keeps uncertain shortcuts read-only and omits provider text', async () => {
  const s = shortcutScenario();
  s.options.driver.step = async () => {
    s.calls.push(1);
    throw Object.assign(Error('synthetic provider text'), {
      shortcutEvidence: { reason: 'focus', scans: 1, scanMs: 42, foreground: 'source', focus: 'menu',
        title: 'synthetic title' },
    });
  };
  const { clarification } = await s.run();
  const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
  assert.equal(result.pendingShortcut, 'Entry panel');
  assert.match(result.guidance, /1 scan in 42 ms.*original window.*menu/);
  assert.doesNotMatch(result.guidance, /synthetic/);
  assert.equal(result.more, false);
  assert.equal(s.calls.length, 1);
  assert.equal(s.history.length + s.steps.length, 0);
  assert.match(inspectShortcut(view(210), result.pendingShortcut), /Incomplete/);
  assert.match(inspectShortcut({ ...view(1), shortcutFocus: 'stable', shortcutMatch: '@id:heading', controls: [{ role: 'text', automationId: 'heading' }] }, '@id:heading'), /visible.*No step recorded/);
});

test('unreadable excluded names prevent confirmation despite one visible heading', async () => {
  const inspected = { ...view(1), shortcutFocus: 'stable', shortcutMatch: null,
    controls: [{ role: 'text', controlType: 'Text', name: binding.expected, uniqueShortcutName: false }] };
  for (const duringScan of [true, false]) {
    const s = shortcutScenario(inspected);
    if (duringScan) s.options.driver.step = async () => {
      s.calls.push(1);
      throw Object.assign(Error('incomplete scan'), { shortcutEvidence: {
        reason: 'incomplete', scans: 1, scanMs: 14, foreground: 'source', focus: 'unchanged',
      } });
    };
    const { clarification } = await s.run();
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(result.pendingShortcut, binding.expected);
    assert.equal(result.more, false);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.steps, []);
    assert.deepEqual(s.history, []);
    assert.match(inspectShortcut(inspected, result.pendingShortcut), /unconfirmed.*Read-only inspection/);
  }
});

test('a pending shortcut cannot authorize pinned reads or recording despite verified scans', async () => {
  const s = shortcutScenario();
  const { clarification } = await s.run();
  let reads = 0;
  s.options.driver.step = async () => {
    s.calls.push(1);
    s.options.driver.snapshot = async () => { reads++; return view(1); };
    return { ...verifiedShortcut(), pending: true };
  };
  const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
  assert.equal(result.pendingShortcut, binding.expected);
  assert.equal(result.more, false);
  assert.equal(reads, 0);
  assert.equal(s.calls.length, 1);
  assert.equal(s.steps.length + s.history.length, 0);
});

test('unreadable chrome withholds shortcuts while preserving indexed navigation', async () => {
  const initial = { ...view(201, true), navigation: [{ ...target, controlType: 'CustomInvoke' }],
    shortcutStamp: null, bindings: { F8: binding.binding } };
  const s = supervised(initial);
  s.options.shortcuts = [binding];
  const { clarification } = await s.run();
  assert.equal(clarification.options.length, 1);
  assert(!clarification.keys?.includes('F8'));
  assert.equal(s.calls.length, 0);
  await s.run({ id: clarification.id, choice: 0 });
  assert.deepEqual(s.calls, [['click ' + target.selector, { navigationStamp: initial.navigationStamp }]]);
});

test('Explore requires the verified window and unique destination on both pinned reads', async () => {
  const marker = { role: 'text', name: 'Entry panel' };
  const destination = { ...view(1), candidates: 2, windowToken: '2', controls: [marker], text: marker.name,
    shortcutFocus: 'stable', shortcutMatch: marker.name };
  for (const change of [null, { candidates: undefined }, { candidates: 0 }, { candidates: 1 },
    { candidates: 1.5 }, { candidates: 3 }, { counts: [1, 2] }, { counts: [2, 1] },
    { coverageReasons: ['skippedWindow'] },
    { windowToken: '3' }, { controls: [] }, { controls: [marker, marker] },
    { controls: [{ ...marker, role: 'input' }] }, { backend: 'uia2' }]) {
    const s = shortcutScenario();
    const { clarification } = await s.run();
    const reads = [];
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.options.driver.snapshot = async pinned => {
        reads.push(pinned);
        if (change?.counts) return { ...destination, candidates: change.counts[reads.length - 1] };
        return { ...destination, ...change };
      };
      return { matched: true, candidates: 2, windowToken: '2', scans: 2,
        shortcutEvidence: { reason: 'verified', scans: 2, scanMs: 45, foreground: 'sameProcess', focus: 'changed' } };
    };
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.deepEqual(reads, [true, true]);
    assert.equal(s.calls.length, 1);
    assert.equal(result.more, !change);
    assert.equal(!!result.pendingShortcut, !!change);
    assert.equal(s.history.length, change ? 0 : 1);
    assert.equal(s.steps.length, s.history.length);
    if (!change) assert.deepEqual(s.steps, ['shortcut owned F8 -> Entry panel']);
  }
});

test('a duplicate beyond the inventory on either final scan prevents shortcut recording', async () => {
  for (const byId of [false, true]) {
    const marker = { role: 'text', name: 'Entry panel', automationId: 'heading' };
    const expected = byId ? '@id:heading' : marker.name;
    const tree = [marker, ...view(200).controls, { ...marker, ...(byId ? { name: 'Other' } : { automationId: 'other' }) }];
    const inventory = tree.slice(0, 200);
    for (const duplicateAt of [0, 1, -1]) {
      const s = shortcutScenario();
      s.options.shortcuts = [{ ...binding, expected }];
      s.options.interpret = async () => ({ answer: 'F8 visible', selector: 'shortcut F8 -> ' + expected });
      const { clarification } = await s.run();
      let reads = 0;
      s.options.driver.step = async () => {
        s.calls.push(1);
        s.options.driver.snapshot = async () => {
          const visible = reads++ === duplicateAt ? tree : inventory.concat(target);
          const unique = field => visible.filter(c => c[field] === marker[field]).length === 1;
          return { ...view(201), text: marker.name, shortcutFocus: 'stable',
            shortcutMatch: unique(byId ? 'automationId' : 'name') ? expected : null, controls: [
            { ...marker, uniqueShortcutId: unique('automationId'), uniqueShortcutName: unique('name') },
            ...inventory.slice(1),
          ] };
        };
        return verifiedShortcut();
      };
      const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
      assert.equal(reads, 2);
      assert.equal(s.calls.length, 1);
      assert.equal(result.more, duplicateAt === -1);
      assert.equal(s.steps.length, duplicateAt === -1 ? 1 : 0);
      assert.equal(s.history.length, s.steps.length);
    }
    assert.match(inspectShortcut({ ...view(201), controls: inventory }, expected), /Incomplete/);
  }
});

test('stale selection after uncertain shortcut keeps the recording read-only and consumes the choice', async () => {
  const recording = { id: 'session', steps: [], windowChoices: [{ number: 7 }], pendingOutcome: { shortcut: 'Heading' },
    driver: { async selectWindow() { throw Object.assign(Error('synthetic detail'), { focusRequired: true }); } } };
  const result = await selectRecordingWindow(recording, 7);
  assert(result.readOnly && result.paused && !result.more);
  assert.doesNotMatch(result.text, /synthetic/);
  await assert.rejects(selectRecordingWindow(recording, 7), /Refresh the window list/);
});

test('a unique destination at position 201 remains verifiable without expanding the inventory', async () => {
  for (const expected of ['Entry panel', '@id:heading']) {
    const s = shortcutScenario();
    s.options.shortcuts = [{ ...binding, expected }];
    s.options.interpret = async () => ({ answer: 'F8 visible', selector: 'shortcut F8 -> ' + expected });
    const { clarification } = await s.run();
    const tree = [...s.initial.controls, { name: 'Entry panel', automationId: 'heading', role: 'text' }];
    const destination = { ...s.initial, controls: tree.slice(0, 200), shortcutFocus: 'stable',
      shortcutMatch: tree.filter(c => expected === c.name || expected === '@id:' + c.automationId).length === 1
        ? expected : null };
    assert.equal(destination.controls.length, 200);
    assert.match(inspectShortcut(destination, expected), /visible.*No step recorded/);
    assert.match(inspectShortcut({ ...destination, shortcutMatch: null }, expected), /Incomplete/);
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.change(destination);
      return { matched: true, windowToken: '1', scans: 2,
        shortcutEvidence: { reason: 'verified', scans: 2, scanMs: 32, foreground: 'source', focus: 'unchanged' } };
    };
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(result.more, true, result.guidance);
    assert.deepEqual(s.steps, ['shortcut F8 -> ' + expected]);
    assert.equal(s.calls.length, 1);
  }
});

test('a delayed menu or lost focus on either pinned read suspends Explore without recording', async () => {
  for (const [index, focus, inventoryChanged] of [[1, 'menu', true], [1, 'stable', true], [1, 'stable', 'button'],
    [0, 'menu'], [1, 'menu'], [0, 'changed'], [1, 'changed'], [1, 'unknown'], [1, undefined]]) {
    const s = shortcutScenario();
    const { clarification } = await s.run();
    const reads = [];
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.options.driver.snapshot = async pinned => {
        const position = reads.length;
        reads.push(pinned);
        return { ...view(1), text: binding.expected,
          controls: [{ name: binding.expected, role: 'text' },
            ...(inventoryChanged && position === 1 ? [{ ...target, name: 'Synthetic popup',
              controlType: inventoryChanged === 'button' ? 'Button' : 'MenuItem' }] : [])],
          shortcutMatch: binding.expected,
          shortcutFocus: position === index ? focus : 'stable' };
      };
      return { matched: true, windowToken: '1', scans: 2,
        shortcutEvidence: { reason: 'verified', scans: 2, scanMs: 32, foreground: 'source', focus: 'unchanged' } };
    };
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.deepEqual(reads, [true, true]);
    assert.equal(result.more, false);
    assert.equal(result.pendingShortcut, binding.expected);
    if (focus === 'menu') {
      assert.match(result.guidance, /2 scans in 32 ms.*original window.*A menu is active/);
      assert.doesNotMatch(result.guidance, /Synthetic popup|Focus unchanged/);
      const recovered = await s.options.driver.snapshot(true);
      assert.match(inspectShortcut(recovered, result.pendingShortcut), /Read-only inspection.*No step recorded/);
    } else if (inventoryChanged === 'button') assert.match(result.guidance, /did not remain visible/);
    else if (focus === 'stable') assert.match(result.guidance, /Inline menu visible.*Focus unchanged/);
    else if (focus === 'changed') {
      assert.match(result.guidance, /2 scans in 32 ms.*original window.*Focus changed\./);
      assert.doesNotMatch(result.guidance, /unknown|unavailable/i);
    } else assert.match(result.guidance, /Focus unknown/);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length + s.history.length, 0);
  }
});

for (const item of [
  ...['Pane', 'Group', 'ToolBar', 'List'].map(controlType => ({ controlType, automationId: '', expanded: true })),
  { ...target, expanded: true, menuBarItem: true },
  { controlType: 'Custom', automationId: 'CardOptions', name: 'Options', expanded: true },
  { controlType: 'Custom', automationId: 'FinderMenu', name: 'Options', expanded: true },
  { controlType: 'ComboBox', automationId: 'Choices', name: 'Options', expanded: true },
  { controlType: 'Button', automationId: 'OpenMenu', name: 'Options', expanded: true },
  { controlType: 'SplitButton', automationId: 'OpenMenu', name: 'Options', expanded: true },
]) test(`expanded ${item.controlType} ${item.automationId} blocks dispatch and either pinned read with stable native focus`, async () => {
  const blocked = shortcutScenario();
  blocked.initial.controls[0] = item;
  assert(!(await blocked.run()).clarification?.keys?.includes('F8'));
  assert.equal(blocked.calls.length, 0);

  for (const index of [0, 1, -1]) {
    const s = shortcutScenario();
    const closed = { ...item, expanded: false, collapsed: item.controlType === 'Custom' };
    s.initial.controls[0] = closed;
    const { clarification } = await s.run();
    const reads = [];
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.options.driver.snapshot = async pinned => {
        assert.equal(pinned, true);
        const snapshot = { ...view(2), text: binding.expected, shortcutFocus: 'stable',
          shortcutMatch: binding.expected, controls: [reads.length === index ? item : closed,
            { role: 'text', controlType: item.controlType === 'ComboBox' && index >= 0 ? 'ListItem' : 'Text',
              name: binding.expected, uniqueShortcutName: true }] };
        reads.push(snapshot);
        return snapshot;
      };
      return verifiedShortcut();
    };
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(reads.length, 2);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length, index < 0 ? 1 : 0);
    assert.equal(s.history.length, s.steps.length);
    if (index >= 0) {
      assert.equal(result.pendingShortcut, binding.expected);
      assert.match(result.guidance, /Inline menu visible/);
      assert.match(inspectShortcut(reads[index], result.pendingShortcut), /unconfirmed.*Read-only inspection/);
    } else {
      assert.match(inspectShortcut(reads[1], binding.expected), /Expected control visible/);
    }
  }
});

for (const menu of [
  [{ controlType: 'Custom', automationId: 'FinderMenu', expanded: false }],
  [{ role: 'menu', controlType: 'Menu', name: 'Synthetic options' }],
  [{ controlType: 'Pane' }, { ...target, expanded: false }, { ...target, name: 'Synthetic options' }],
]) test('a sibling menu overrides a matching marker under ' + menu[0].controlType, async () => {
  const blocked = shortcutScenario();
  blocked.initial.controls.push(...menu);
  assert(!(await blocked.run()).clarification?.keys?.includes('F8'));
  assert.equal(blocked.calls.length, 0);
  const destination = { ...view(2), text: binding.expected,
    shortcutFocus: 'stable', shortcutMatch: binding.expected, controls: [
      { role: 'text', controlType: 'Text', name: binding.expected, uniqueShortcutName: true },
      ...menu,
    ] };
  const s = shortcutScenario(destination);
  const { clarification } = await s.run();
  const paused = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
  assert.equal(paused.more, false);
  assert.equal(paused.pendingShortcut, binding.expected);
  assert.match(paused.guidance, /Inline menu visible.*2 scans in 32 ms.*original window.*Focus unchanged/);
  assert.doesNotMatch(paused.guidance, /Synthetic options/);
  assert.match(inspectShortcut(destination, paused.pendingShortcut), /unconfirmed.*Read-only inspection/);
  assert.equal(s.calls.length, 1);
  assert.equal(s.steps.length + s.history.length, 0);
});

test('a closed menu launcher allows confirmation and read-only inspection of a separate marker', async () => {
  const launcher = { role: 'button', controlType: 'Button', automationId: 'OpenMenu', name: 'Options' };
  const destination = { ...view(2), text: binding.expected, shortcutFocus: 'stable',
    shortcutMatch: binding.expected, controls: [launcher,
      { role: 'text', controlType: 'Text', name: binding.expected, uniqueShortcutName: true }] };
  const s = shortcutScenario(destination);
  s.initial.controls[0] = launcher;
  const { clarification } = await s.run();
  assert.deepEqual(clarification.keys, ['F8']);
  assert.equal(s.calls.length, 0);
  const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
  assert.equal(result.more, true);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.steps, ['shortcut F8 -> Entry panel']);
  assert.equal(s.history.length, 1);
  assert.match(inspectShortcut(destination, binding.expected), /Expected control visible/);
});

test('a permanent menu bar permits a verified shortcut but a popup alongside it blocks recording', async () => {
  const bar = { role: 'menu', controlType: 'MenuBar', automationId: 'MainMenu' };
  for (const popup of [false, true]) {
    const controls = [bar, { role: 'text', controlType: 'Text', name: binding.expected, uniqueShortcutName: true }];
    if (popup) controls.push({ role: 'other', controlType: 'Pane', automationId: 'FinderMenu' });
    const s = shortcutScenario({ ...view(controls.length), controls, text: binding.expected,
      shortcutFocus: 'stable', shortcutMatch: binding.expected });
    s.initial.controls[0] = bar;
    const { clarification } = await s.run();
    assert.deepEqual(clarification.keys, ['F8']);
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length, popup ? 0 : 1);
    assert.equal(result.more, !popup);
    if (popup) assert.match(result.guidance, /Inline menu visible.*Focus unchanged/);
  }
});

for (const controlType of ['ToolBar', 'List', 'Tree']) test(`a named ${controlType} menu on either pinned read invalidates a nested destination`, async () => {
  for (const menuRead of [0, 1, -1]) {
    const s = shortcutScenario();
    const { clarification } = await s.run();
    const reads = [];
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.options.driver.snapshot = async pinned => {
        assert.equal(pinned, true);
        const snapshot = { ...view(3), shortcutFocus: 'stable', shortcutMatch: binding.expected,
          text: binding.expected, controls: [
            { controlType, automationId: reads.length === menuRead ? 'ActionsMenu' : 'Actions' },
            { controlType: 'Pane', depth: 1 },
            { controlType: 'Text', depth: 2, name: binding.expected, uniqueShortcutName: true },
          ] };
        if (controlType === 'List') {
          // The full-tree match must not override menu evidence in the inventory.
          snapshot.truncated = true;
          snapshot.controls.pop();
          while (snapshot.controls.length < 200)
            snapshot.controls.push({ controlType: 'Text', name: 'Cell', depth: 2 });
        }
        reads.push(snapshot);
        return snapshot;
      };
      return verifiedShortcut();
    };
    const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(reads.length, 2);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length, menuRead < 0 ? 1 : 0);
    assert.equal(s.history.length, s.steps.length);
    if (menuRead >= 0) {
      assert.equal(result.pendingShortcut, binding.expected);
      assert.match(result.guidance, /Inline menu visible.*Focus unchanged/);
      assert.match(inspectShortcut(reads[menuRead], result.pendingShortcut), controlType === 'List'
        ? /Incomplete window evidence.*Read-only inspection/ : /unconfirmed.*Read-only inspection/);
    }
  }
});

for (const controlType of ['Pane', 'Group', 'Custom', 'ToolBar', 'List']) {
  test(`named ${controlType} menus block dispatch and override stable agent evidence`, async () => {
    const container = { role: 'other', controlType, automationId: 'OptionsMenu' };
    const destination = { ...view(2), text: binding.expected, shortcutFocus: 'stable',
      shortcutMatch: binding.expected, controls: [container,
        { role: 'text', controlType: 'Text', name: binding.expected, uniqueShortcutName: true }] };
    const s = shortcutScenario(destination);
    const { clarification } = await s.run();
    const paused = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(paused.more, false);
    assert.equal(paused.pendingShortcut, binding.expected);
    assert.match(paused.guidance, /Inline menu visible/);
    assert.match(inspectShortcut(destination, paused.pendingShortcut), /unconfirmed.*Read-only inspection/);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length + s.history.length, 0);

    const blocked = shortcutScenario();
    blocked.initial.controls.unshift(container);
    const result = await blocked.run();
    assert(!result.clarification?.keys?.includes('F8'));
    assert.equal(blocked.calls.length + blocked.steps.length, 0);
  });
}

test('legacy menu text cannot confirm Explore or read-only destination evidence', async () => {
  const menu = { ...view(2), text: binding.expected, controls: [
    { role: 'menu', controlType: 'Menu', name: 'Actions' },
    { role: 'text', controlType: 'Text', name: binding.expected, depth: 1 },
  ] };
  const legacy = { matched: true, scans: 2, scanMs: 48 };
  assert.equal(confirmedShortcut(legacy), false);
  for (const result of [legacy, verifiedShortcut()]) {
    const s = shortcutScenario(menu);
    const { clarification } = await s.run();
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.change(menu);
      return result;
    };
    const paused = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(paused.pendingShortcut, binding.expected);
    assert.equal(paused.more, false);
    if (result === legacy) assert.match(paused.guidance, /Incomplete destination evidence.*2 scans in 48 ms.*unknown/);
    assert.match(inspectShortcut(await s.options.driver.snapshot(true), paused.pendingShortcut),
      /unconfirmed.*Read-only inspection.*No step recorded/);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length + s.history.length, 0);
  }
});

test('an existing inline menu blocks even a stamped shortcut from an older helper', async () => {
  const s = shortcutScenario();
  const { clarification } = await s.run();
  s.initial.controls.unshift({ controlType: 'Menu', role: 'other', name: 'Options' });
  const result = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
  assert(!result.clarification?.keys?.includes('F8'));
  assert.equal(s.calls.length + s.steps.length + s.history.length, 0);
});

test('either pinned inspection distinguishes provider failures from foreground loss and preserves timing', async () => {
  for (const index of [0, 1]) for (const failure of ['scan', 'windows', null]) {
    const s = shortcutScenario();
    const { clarification } = await s.run();
    let reads = 0;
    s.options.driver.step = async () => {
      s.calls.push(1);
      s.options.driver.snapshot = async pinned => {
        assert.equal(pinned, true);
        if (reads++ === index) throw Object.assign(Error('synthetic failure'), {
          focusRequired: failure !== 'scan', shortcutEvidence: failure ? {
            reason: failure, foreground: failure === 'scan' ? 'source' : 'foreign',
            focus: failure === 'scan' ? 'unchanged' : 'unknown', scans: 2, scanMs: 32,
            title: 'synthetic title',
          } : undefined,
        });
        return { ...view(1), text: binding.expected, shortcutMatch: binding.expected, shortcutFocus: 'stable',
          controls: [{ role: 'text', name: binding.expected }] };
      };
      return verifiedShortcut();
    };
    const paused = await s.run({ id: clarification.id, choice: 0, confirmKey: 'F8' });
    assert.equal(reads, index + 1);
    assert.equal(paused.pendingShortcut, binding.expected);
    assert.equal(paused.more, false);
    if (failure === 'scan') {
      assert.match(paused.guidance, /Destination scan failed.*2 scans in 32 ms.*original window.*Focus unchanged/);
      assert.doesNotMatch(paused.guidance, /foreground changed|ownership/);
    } else {
      assert.match(paused.guidance, /2 scans in 32 ms.*Focus unknown/);
      assert.match(paused.guidance, failure ? /another process/ : /Foreground window is unknown/);
      assert.doesNotMatch(paused.guidance, /original window|unchanged/);
    }
    assert.doesNotMatch(paused.guidance, /synthetic|scans matched/);
    assert.match(inspectShortcut(await s.options.driver.snapshot(true), paused.pendingShortcut), /Read-only inspection/);
    assert.equal(s.calls.length, 1);
    assert.equal(s.steps.length + s.history.length, 0);
  }
});

test('read-only shortcut inspection binds the marker to the offered and selected window set', async () => {
  const pendingOutcome = { shortcut: 'Heading' };
  const snapshot = { ...view(1), windowToken: '2', candidates: 2, shortcutFocus: 'changed',
    shortcutMatch: 'Heading', controls: [{ role: 'text', name: 'Heading' }] };
  const selected = { windowToken: '2', candidates: 2 };
  const recording = { pendingOutcome, steps: [], driver: { selectWindow: async () => selected } };
  const inspect = changes => inspectShortcut({ ...snapshot, ...changes }, pendingOutcome.shortcut, pendingOutcome.selection);
  assert.match(inspect(), /unconfirmed/);
  recording.windowChoices = [{ number: 1 }, { number: 2 }];
  await selectRecordingWindow(recording, 2);
  for (const shortcutFocus of ['stable', 'changed']) {
    for (const changes of [{ windowToken: '3' }, { candidates: 1 }, { candidates: 3 }])
      assert.match(inspect({ shortcutFocus, ...changes }), /unconfirmed.*Read-only inspection.*No step recorded/);
  }
  assert.match(inspect(), /visible.*Read-only inspection.*No step recorded/);
  recording.windowChoices = [{ number: 1 }, { number: 2 }, { number: 3 }];
  await selectRecordingWindow(recording, 2);
  assert.match(inspect(), /unconfirmed/);
  assert.deepEqual(recording.steps, []);
});

test('a menu shortcut cannot compete with a different toolbar hint for the same key', async () => {
  const entry = { ...target, name: 'F4 Search depot', controlType: 'MenuShortcut',
    automationId: 'itemDepot', selector: '@id:itemDepot' };
  const initial = { ...view(230, true), navigation: [entry], bindings: {} };
  for (const item of [{ name: 'F4' }, { automationId: 'F4' }, { helpText: 'Shipment search (F4)' }]) {
    const changed = { ...initial, navigationHints: [
      { name: '', role: 'text', automationId: '', controlType: 'NavigationHint', enabled: false,
        helpText: 'Shipment lookup', ...item },
    ] };
    for (const early of [true, false]) {
      const s = supervised(early ? changed : initial);
      s.options.goal = 'Open depot search';
      s.options.interpret = async ({ controls }) => {
        assert.equal(controls.some(c => c.selector === entry.selector), !early);
        s.change(changed);
        return { selector: entry.selector };
      };
      await s.run();
      assert.deepEqual(s.calls, []);
    }
  }
});
