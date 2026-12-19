import { exitTrace } from '../runner/step-syntax.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mountMigration } from './migration.js';
import { saveQueue, sealReview } from './migration-cases.js';

const tab = 'exact-tab-selection @scope:Shell/Pages = Inventory';
const button = 'exact-button-text @id:Print = Print report';

function dialog(t) {
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', remove() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      replaceChildren(...options) { this.options = options; this.value = options[0]?.value ?? ''; },
      showModal() { this.open = true; },
      close() { this.open = false; },
    });
    return elements.get(id);
  }
  globalThis.document = {
    getElementById: get,
    createElement(tag) {
      assert.equal(tag, 'a');
      return { click() { state.downloads.push(this.download); } };
    },
  };
  globalThis.Option = class { constructor(label, value) { this.label = label; this.value = value; } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  const apps = [
    { target: 'site', kind: 'web' },
    { target: 'old', kind: 'windows', backend: 'uia2' },
    { target: 'new', kind: 'windows', backend: 'uia3', remote: true },
  ];
  const state = { target: 'site', docs: '', applied: [], downloads: [] };
  mountMigration({
    esc: String,
    async api(path, { target }) {
      if (path === 'intelligence' && state.discovery) return state.discovery(target);
      assert.equal(path, 'learn/backend');
      assert.equal(target, 'new');
      state.probes = (state.probes || 0) + 1;
      if (state.liveError) throw Error('Unavailable');
      return state.live ?? { backend: apps[2].backend };
    },
    catalog: () => apps,
    async refreshCatalog() {
      if (state.pending) await state.pending;
      if (state.offline) throw Error('offline');
      if (state.server) apps.splice(0, apps.length, ...structuredClone(state.server));
    },
    existing: () => state.docs,
    builderTarget: () => state.target,
    builderMode: () => state.mode,
    apply: (...args) => state.applied.push(args),
  });
  async function load(script) {
    const input = get('migrationFiles');
    input.files = [new File([saveQueue([{ source: 'Sample', reviewed: true, script }])], 'queue.json')];
    await input.onchange({ target: input });
  }
  return { get, apps, state, load };
}

test('standalone migration ignores hidden setup and passes the reviewed target to new setup', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.target = 'new';
  state.docs = 'see Hidden';
  await get('migrate').onclick();
  await load(tab);
  assert.match(get('migrationCounts').textContent, /^0 Ready/);
  state.target = 'site';
  for (const id of ['old', 'new']) {
    get('migrationTarget').value = id;
    await get('migrationTarget').onchange();
    assert.equal(get('planBatches').disabled, id === 'old');
  }
  get('nextBatch').onclick();
  assert.equal(get('applyBatch').disabled, false);
  await get('applyBatch').onclick();
  assert.deepEqual(state.applied, [[tab, true, apps[2]]]);
});

test('append checks existing requirements for planning, export and apply, including live backend changes', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.docs = 'see Welcome\nas viewer: edge: ' + tab + ' | see Inventory';
  state.target = 'old';
  await get('migrateDocs').onclick();
  await load(button);
  assert.match(get('planSummary').textContent, /Existing requirements.*UIA3/);
  for (const action of ['planBatches', 'saveManifest', 'applyBatch']) {
    assert.equal(get(action).disabled, true);
    state.target = 'new';
    apps[2].backend = 'uia3';
    await get('migrateDocs').onclick();
    get('nextBatch').onclick();
    assert.equal(get(action).disabled, false);
    delete apps[2].backend;
    await get(action).onclick();
    assert.match(get('planSummary').textContent, /unknown.*UIA3/);
    assert.equal(get(action).disabled, true);
    assert.deepEqual(state.applied, []);
  }
  apps[2].backend = 'uia3';
  await get('migrateDocs').onclick();
  get('nextBatch').onclick();
  await get('applyBatch').onclick();
  assert.deepEqual(state.applied, [[state.docs + '\n' + button, false, apps[2]]]);
});

test('append checks list markers before profile and edge prefixes in existing requirements', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.target = 'old';
  await get('migrateDocs').onclick();
  await load(button);
  for (const line of [
    '- exact-tab-selection @id:Pages = Inventory',
    '  * edge: ' + tab,
    '  12.\tas reader: edge: ' + tab + ' | see Inventory',
  ]) {
    state.docs = 'see Welcome\r\n' + line;
    for (const backend of ['uia2', undefined, 'uia3']) {
      state.target = backend === 'uia2' ? 'old' : 'new';
      apps[2].backend = backend;
      await get('migrateDocs').onclick();
      get('nextBatch').onclick();
      const blocked = backend !== 'uia3';
      if (blocked) assert.match(get('planSummary').textContent, /Existing requirements.*UIA3/);
      for (const action of ['planBatches', 'saveManifest', 'applyBatch'])
        assert.equal(get(action).disabled, blocked, action + ' for ' + line);
    }
  }
  assert.deepEqual(state.applied, []);
});

for (const action of ['planBatches', 'saveManifest', 'applyBatch']) {
  test(action + ' rechecks server verification despite a cached UIA3 target', async (t) => {
    const { get, apps, state, load } = dialog(t);
    state.server = structuredClone(apps);
    state.target = 'new';
    await get('migrateDocs').onclick();
    await load(tab);
    get('nextBatch').onclick();
    assert.equal(get(action).disabled, false);
    delete state.server[2].backend;
    assert.equal(apps[2].backend, 'uia3');
    await get(action).onclick();
    assert.match(get('migrationCounts').textContent, /^0 Ready/);
    assert.equal(get(action).disabled, true);
    assert.deepEqual(state.applied, []);
    assert.equal(get('migration').open, true);
    assert.deepEqual(state.downloads, []);
  });
}

test('standalone migration blocks on verification failure and recovers after reconnect', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.server = structuredClone(apps);
  await get('migrate').onclick();
  get('migrationTarget').value = 'new';
  await get('migrationTarget').onchange();
  await load(tab);
  get('nextBatch').onclick();
  state.offline = true;
  await get('applyBatch').onclick();
  assert.match(get('migrationCounts').textContent, /^0 Ready/);
  assert.match(get('migrationNotice').textContent, /Unable to verify/);
  assert.deepEqual(state.applied, []);
  state.offline = false;
  await get('migrate').onclick();
  get('nextBatch').onclick();
  await get('applyBatch').onclick();
  assert.deepEqual(state.applied, [[tab, true, apps[2]]]);
});

test('changing targets during a refresh cancels the pending migration', async (t) => {
  const { get, apps, state, load } = dialog(t);
  await get('migrate').onclick();
  get('migrationTarget').value = 'new';
  await load(button);
  get('nextBatch').onclick();
  const { promise, resolve } = Promise.withResolvers();
  state.pending = promise;
  const applying = get('applyBatch').onclick();
  get('migrationTarget').value = 'old';
  get('migrationTarget').onchange();
  resolve();
  await applying;
  assert.deepEqual(state.applied, []);
  await get('applyBatch').onclick();
  assert.deepEqual(state.applied, [[button, true, apps[1]]]);
});

test('manifest rechecks tab requirements already in the builder before downloading', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.target = 'new';
  state.docs = 'edge: ' + tab;
  state.server = structuredClone(apps);
  await get('migrateDocs').onclick();
  await load(button);
  assert.equal(get('saveManifest').disabled, false);
  state.server[2].backend = 'uia2';
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, []);
  assert.match(get('planSummary').textContent, /Existing requirements.*UIA2.*UIA3/);
  state.server[2].backend = 'uia3';
  await get('migrateDocs').onclick();
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, ['qa-migration-manifest.json']);
});

for (const action of ['planBatches', 'saveManifest', 'applyBatch']) {
  test(action + ' detects a runner restart even when both catalogs still report UIA3', async (t) => {
    const { get, apps, state, load } = dialog(t);
    state.target = 'new';
    state.server = structuredClone(apps);
    state.live = { backend: 'uia3' };
    await get('migrateDocs').onclick();
    await load(tab);
    get('nextBatch').onclick();
    assert.equal(get(action).disabled, false);
    assert.equal(state.probes, 1);

    state.live = { backend: 'uia2' };
    await get(action).onclick();
    assert.equal(state.probes, 2);
    assert.equal(apps[2].backend, 'uia3');
    assert.equal(state.server[2].backend, 'uia3');
    assert.match(get('migrationCounts').textContent, /^0 Ready/);
    assert.equal(get(action).disabled, true);
    assert.deepEqual(state.downloads, []);
    assert.deepEqual(state.applied, []);
  });
}

test('standalone selection verifies the runner and refuses export when status becomes unavailable', async (t) => {
  const { get, state, load } = dialog(t);
  await get('migrate').onclick();
  await load(tab);
  state.live = { backend: 'uia2' };
  get('migrationTarget').value = 'new';
  await get('migrationTarget').onchange();
  assert.match(get('migrationCounts').textContent, /^0 Ready/);
  state.live.backend = 'uia3';
  await get('migrate').onclick();
  assert.equal(get('saveManifest').disabled, false);
  state.liveError = true;
  await get('saveManifest').onclick();
  assert.match(get('migrationCounts').textContent, /^0 Ready/);
  assert.deepEqual(state.downloads, []);
});

for (const target of ['old', 'new']) {
  test('button-only migration survives catalog failure on ' + target, async (t) => {
    const { get, state, load } = dialog(t);
    state.target = target;
    await get('migrateDocs').onclick();
    await load(button);
    state.offline = true;
    await get('planBatches').onclick();
    assert.match(get('batchCount').textContent, /^1 selected/);
    await get('saveManifest').onclick();
    assert.deepEqual(state.downloads, ['qa-migration-manifest.json']);
    await get('applyBatch').onclick();
    assert.equal(state.applied.length, 1);
    assert.equal(state.applied[0][0], button);
    assert.equal(state.applied[0][2].target, target);
    assert.equal(state.applied[0][2].backend, undefined);
  });
}

test('catalog failure blocks a ready tab plan but permits exporting the remaining button', async (t) => {
  const { get, state, load } = dialog(t);
  state.target = 'new';
  await get('migrateDocs').onclick();
  await load(tab);
  await load(button);
  assert.match(get('migrationCounts').textContent, /^2 Ready/);
  state.offline = true;
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, []);
  assert.match(get('migrationCounts').textContent, /^1 Ready.*1 Review/);
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, ['qa-migration-manifest.json']);
});

test('an offline tab in review leaves button planning, export and apply available', async (t) => {
  const { get, state, load } = dialog(t);
  state.target = 'new';
  state.liveError = true;
  await get('migrateDocs').onclick();
  await load(tab);
  await load(button);
  assert.match(get('migrationCounts').textContent, /^1 Ready/);
  await get('planBatches').onclick();
  assert.match(get('batchCount').textContent, /^1 selected/);
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, ['qa-migration-manifest.json']);
  await get('applyBatch').onclick();
  assert.equal(state.probes, 1);
  assert.equal(state.applied.length, 1);
  assert.equal(state.applied[0][0], button);
  assert.equal(state.applied[0][2].backend, undefined);
});

test('applying only a button does not depend on an unselected ready tab', async (t) => {
  const { get, state, load } = dialog(t);
  state.target = 'new';
  await get('migrateDocs').onclick();
  await load(button);
  await load(tab);
  assert.match(get('migrationCounts').textContent, /^2 Ready/);
  get('caseList').onchange({ target: { dataset: { index: 0 }, checked: true } });
  state.liveError = true;
  await get('applyBatch').onclick();
  assert.equal(state.probes, 1);
  assert.equal(state.applied[0][0], button);
});

for (const backend of ['uia2', undefined]) {
  test('button apply drops cached tab readiness when the catalog reports ' + (backend ?? 'unknown'), async (t) => {
    const { get, apps, state, load } = dialog(t);
    state.target = 'new';
    state.server = structuredClone(apps);
    await get('migrateDocs').onclick();
    await load(button);
    await load(tab);
    assert.match(get('migrationCounts').textContent, /^2 Ready/);
    get('caseList').onchange({ target: { dataset: { index: 0 }, checked: true } });
    state.server[2].backend = backend;
    await get('applyBatch').onclick();
    assert.equal(state.probes, 1);
    assert.match(get('migrationCounts').textContent, /^1 Ready.*1 Review/);
    assert.equal(state.applied.length, 1);
    assert.equal(state.applied[0][0], button);
    assert.notEqual(state.applied[0][2].backend, 'uia3');
  });
}

test('appending to standard coverage preserves excluded tab checks and rechecks mode on apply', async (t) => {
  const { get, state, load } = dialog(t);
  state.target = 'old';
  state.mode = 'standard';
  state.docs = '  * as viewer: EDGE: ' + tab;
  await get('migrateDocs').onclick();
  await load(button);
  get('nextBatch').onclick();
  assert.equal(get('applyBatch').disabled, false);
  state.mode = 'both';
  await get('applyBatch').onclick();
  assert.match(get('planSummary').textContent, /Existing requirements.*UIA3/);
  assert.deepEqual(state.applied, []);
});

for (const action of ['planBatches', 'saveManifest', 'applyBatch']) {
  test(action + ' returns tabs to Review when the existing campaign target disappears', async (t) => {
    const { get, apps, state, load } = dialog(t);
    state.target = 'new';
    const original = structuredClone(apps);
    await get('migrateDocs').onclick();
    await load(tab);
    get('nextBatch').onclick();
    assert.match(get('migrationCounts').textContent, /^1 Ready/);
    assert.equal(get(action).disabled, false);

    state.server = original.filter((app) => app.target !== state.target);
    await get(action).onclick();
    assert.match(get('migrationCounts').textContent, /^0 Ready.*1 Review/);
    assert.match(get('batchCount').textContent, /^0 selected/);
    assert.match(get('planSummary').textContent, /configured campaign target/);
    for (const id of ['planBatches', 'saveManifest', 'applyBatch']) assert.equal(get(id).disabled, true);
    assert.deepEqual(state.downloads, []);
    assert.deepEqual(state.applied, []);
    assert.equal(state.probes, 1);

    state.server = original;
    await get('migrateDocs').onclick();
    assert.equal(state.probes, 2);
    assert.match(get('migrationCounts').textContent, /^1 Ready/);
    assert.equal(get('applyBatch').disabled, true);
  });
}

test('standard append checks executable tabs after edge-prefixed prose', async (t) => {
  const { get, state, load } = dialog(t);
  state.mode = 'standard';
  state.target = 'old';
  state.docs = 'edge: Inventory is visible | ' + tab;
  await get('migrateDocs').onclick();
  await load(button);
  for (const line of [state.docs, '  3. as viewer: EDGE: Review inventory | exact-tab-selection @id:Pages = Stock']) {
    state.docs = line;
    await get('migrateDocs').onclick();
    get('nextBatch').onclick();
    assert.match(get('planSummary').textContent, /Existing requirements.*UIA2.*UIA3/);
    for (const action of ['planBatches', 'saveManifest', 'applyBatch'])
      assert.equal(get(action).disabled, true);
  }
  state.target = 'new';
  await get('migrateDocs').onclick();
  get('nextBatch').onclick();
  assert.equal(get('applyBatch').disabled, false);
  state.live = { backend: 'uia2' };
  await get('applyBatch').onclick();
  assert.match(get('planSummary').textContent, /Existing requirements.*UIA2.*UIA3/);
  assert.deepEqual(state.applied, []);
});

for (const backend of ['uia2', undefined]) {
  test('import invalidates live verification after catalog changes to ' + (backend ?? 'unknown'), async (t) => {
    const { get, apps, state, load } = dialog(t);
    state.target = 'new';
    await get('migrateDocs').onclick();
    assert.equal(state.probes, 1);
    apps[2].backend = backend;
    await load(tab);
    assert.match(get('migrationCounts').textContent, /^0 Ready.*1 Review/);
    get('nextBatch').onclick();
    for (const id of ['planBatches', 'saveManifest', 'applyBatch']) assert.equal(get(id).disabled, true);

    apps[2] = { ...apps[2], backend: 'uia3' };
    await load(button);
    assert.match(get('migrationCounts').textContent, /^1 Ready.*1 Review/);
    await get('migrateDocs').onclick();
    assert.equal(state.probes, 2);
    assert.match(get('migrationCounts').textContent, /^2 Ready/);
  });
}

test('a live probe supersedes older catalog data only until a conflicting refresh', async (t) => {
  const { get, apps, state, load } = dialog(t);
  state.target = 'new';
  apps[2].backend = 'uia2';
  state.live = { backend: 'uia3' };
  await get('migrateDocs').onclick();
  await load(tab);
  assert.match(get('migrationCounts').textContent, /^1 Ready/);
  get('nextBatch').onclick();
  apps[2] = { ...apps[2] };
  await load(button);
  assert.match(get('migrationCounts').textContent, /^1 Ready.*1 Review/);
  assert.match(get('batchCount').textContent, /^0 selected/);
});

test('standalone import clears the stale backend label and blocks tab plans', async (t) => {
  const { get, apps, load } = dialog(t);
  const target = get('migrationTarget');
  await get('migrate').onclick();
  target.value = 'new';
  await target.onchange();
  const label = () => target.options.find((option) => option.value === 'new').label;
  assert.match(label(), /UIA3/);
  apps[2] = { ...apps[2], backend: 'uia2' };
  await load(tab);
  assert.equal(target.value, 'new');
  assert.doesNotMatch(label(), /UIA3/);
  assert.match(get('migrationCounts').textContent, /^0 Ready.*1 Review/);
  assert.equal(get('planBatches').disabled, true);
});

test('saved control reviews require current discovery on restore, plan, export and apply', async t => {
  const { get, state } = dialog(t);
  state.target = 'old';
  const at = 'Sample/Action0/Script.mts:1';
  const trace = at + ' Reviewed control Button\n' + at + ' ' + button;
  const item = {
    source: 'Sample/Action0/Script.mts · row 1 · reviewed controls',
    title: 'UFT Windows workflow with control review', steps: trace, sourceMap: trace,
    expected: button, script: button, migrationGap: '', uftTarget: state.target,
    uftImportId: 'b'.repeat(32), uftWindow: JSON.stringify([[null, 'a'.repeat(64)]]),
    uftRequirements: JSON.stringify([[at, 'Button', 'text', '@id:Print = Print report', null]]),
  };
  item.uftProof = await sealReview(item);
  const control = { automationId: 'Print', controlType: 'Button', enabled: true, sensitive: false, treeUnique: true };
  const report = (...controls) => ({
    target: 'old', kind: 'windows', inventories: [{ id: 'sample' }],
    scan: { native: true, surface: 'windows', screens: [
      { provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false, controls },
    ] },
  });
  const replacement = report(control);
  replacement.scan.screens[0].digest = 'b'.repeat(64);
  const differentRoot = report(control);
  differentRoot.scan.screens[0].windowPath = ['Alternate'];
  const retired = { ...report(control), inventories: [] };
  const assertHidden = () => {
    assert.doesNotMatch(get('casePreview').innerHTML, /Print|caseEdit/);
    assert.match(get('casePreview').innerHTML, /details hidden/);
    assert.equal(get('saveMigration').disabled, true);
    assert.deepEqual(state.downloads, []);
  };
  state.discovery = () => retired;
  await get('migrateDocs').onclick();
  const input = get('migrationFiles');
  input.files = [new File([saveQueue([item])], 'queue.json')];
  await input.onchange({ target: input });
  assert.match(get('migrationCounts').textContent, /^0 Ready · 1 Review/);
  assertHidden();
  state.discovery = () => report({ ...control, sensitive: true });
  await get('migrateDocs').onclick();
  assertHidden();
  await get('saveMigration').onclick();
  assertHidden();
  const search = get('caseSearch');
  search.value = '@id:Print';
  search.oninput();
  assert.match(get('caseList').innerHTML, /No matching cases/);
  search.value = '';
  search.oninput();
  assertHidden();
  for (const [action, changed] of [
    ['saveMigration', report({ ...control, sensitive: true })],
    ['planBatches', retired],
    ['saveManifest', replacement],
    ['applyBatch', differentRoot],
    ['saveManifest', report({ ...control, sensitive: true })],
    ['applyBatch', report(control, control)],
    ['applyBatch', report({ ...control, controlType: 'Text' })],
    ['applyBatch', report({ ...control, treeUnique: false })],
    ['applyBatch', { ...report(control), target: 'new' }],
    ['applyBatch', null],
  ]) {
    state.discovery = () => report(control);
    await get('migrateDocs').onclick();
    get('nextBatch').onclick();
    assert.equal(get(action).disabled, false);
    assert.match(get('casePreview').innerHTML, /@id:Print/);
    assert.equal(get('caseEdit').value, button);
    state.discovery = () => {
      if (!changed) throw Error('Unavailable');
      return changed;
    };
    await get(action).onclick();
    assert.match(get('migrationCounts').textContent, /^0 Ready · 1 Review/);
    assert.equal(get('applyBatch').disabled, true);
    assert.deepEqual(state.applied, []);
    assert.deepEqual(state.downloads, []);
    assertHidden();
  }
  state.discovery = () => report(control);
  await get('migrateDocs').onclick();
  get('nextBatch').onclick();
  await get('applyBatch').onclick();
  assert.deepEqual(state.applied.map(args => args[0]), [button]);
  await get('migrateDocs').onclick();
  assert.match(get('migrationCounts').textContent, /1 Added/);
  state.discovery = () => report({ ...control, sensitive: true });
  await get('saveMigration').onclick();
  assertHidden();
  state.discovery = () => report(control);
  await get('migrateDocs').onclick();
  await get('saveMigration').onclick();
  assert.deepEqual(state.downloads, ['qa-migration.json']);
});

test('confirming then skipping a binding keeps a blocked row alongside a savable reviewed workflow', async t => {
  const { restoreQueue } = await import('./migration-cases.js');
  const { get, state } = dialog(t);
  state.target = 'old';
  const controls = ['partialChoice', 'finish'].map(automationId => ({
    automationId, controlType: 'Button', enabled: true, sensitive: false, treeUnique: true,
  }));
  state.discovery = () => ({
    target: 'old', kind: 'windows', inventories: [{ id: 'sample' }],
    scan: { native: true, surface: 'windows', screens: [
      { provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false, controls },
    ] },
  });
  const responses = [];
  globalThis.prompt = message => {
    const answer = message.includes('Second/') ? 'finish' : message.includes('Script.mts:1 ') ? 'partialChoice' : '';
    responses.push(answer);
    return answer;
  };
  globalThis.confirm = () => true;
  t.after(() => { delete globalThis.prompt; delete globalThis.confirm; });
  let download;
  t.mock.method(URL, 'createObjectURL', blob => { download = blob; return 'blob:example'; });
  await get('migrateDocs').onclick();
  const check = 'SwfWindow("Panel").SwfButton("Continue").CheckProperty "text", DataTable("State")';
  const script = (project, body) => Object.assign(new File([body], 'Script.mts'), {
    webkitRelativePath: 'Batch/' + project + '/Action0/Script.mts',
  });
  const folder = get('uftFolder');
  folder.files = [script('First', check + '\n' + check.replace('Continue', 'Later')), script('Second', check)];
  get('uftData').files = [new File(['State\nReady'], 'rows.csv')];
  get('uftReviewControls').checked = true;
  await folder.onchange({ target: folder });
  assert.deepEqual(responses, ['partialChoice', '', 'finish'], get('migrationNotice').textContent);
  assert.match(get('migrationCounts').textContent, /^1 Ready · 1 Review/);
  assert.equal(get('saveMigration').disabled, false);
  controls[0].sensitive = true;
  await get('saveMigration').onclick();
  assert.deepEqual(state.downloads, ['qa-migration.json']);
  const raw = await download.text();
  assert.doesNotMatch(raw, /partialChoice/);
  const restore = text => restoreQueue(new File([text], 'mixed.json'));
  const [blocked, ready] = await restore(raw);
  assert.ok(blocked.uftProof && blocked.uftImportId === ready.uftImportId);
  assert.match(blocked.migrationGap, /Script.mts:2/);
  assert.equal(blocked.script, '');
  assert.equal(ready.script, 'exact-button-text @id:finish = Ready');
  assert.equal(ready.expected, ready.script);
  await assert.rejects(restore(saveQueue([ready])), /source map/);
  await assert.rejects(restore(saveQueue([{ ...blocked, migrationGap: '', script: ready.script }, ready])), /source map/);
  controls[1].sensitive = true;
  await get('saveMigration').onclick();
  assert.equal(get('saveMigration').disabled, true);
  assert.equal(state.downloads.length, 1);
});

test('a partial click review can be saved with ordinary cases even after discovery goes offline', async t => {
  const { readUft } = await import('./uft.js');
  const { restoreQueue, redactBlockedReviews } = await import('./migration-cases.js');
  const { get, state, load } = dialog(t);
  state.target = 'old';
  const click = 'SwfWindow("Panel").SwfButton("Continue").Click';
  const script = Object.assign(new File([click + '\n' + click.replace('Continue', 'Finish')], 'Script.mts'), {
    webkitRelativePath: 'Batch/First/Action0/Script.mts',
  });
  const control = { automationId: 'partialChoice', controlType: 'Button', enabled: true, sensitive: false, treeUnique: true };
  let prompts = 0;
  const { cases } = await readUft([script], undefined, {}, '', site => {
    if (++prompts === 1) return { site, confirmed: true, controlType: 'Button', automationId: control.automationId };
  }, {
    target: 'old', kind: 'windows', inventories: [{ id: 'sample' }],
    scan: { native: true, surface: 'windows', screens: [
      { provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false, controls: [control] },
    ] },
  });
  assert.equal(prompts, 2);
  assert.match(cases[0].sourceMap, /click @id:partialChoice/);
  await assert.rejects(redactBlockedReviews([{ ...cases[0], migrationGap: 'Changed' }]), /verify/);
  let download;
  t.mock.method(URL, 'createObjectURL', blob => { download = blob; return 'blob:example'; });
  await get('migrateDocs').onclick();
  await load(button);
  const input = get('migrationFiles');
  input.files = [new File([saveQueue(cases)], 'partial.json')];
  await input.onchange({ target: input });
  assert.match(get('migrationCounts').textContent, /^1 Ready · 1 Review/);
  assert.equal(get('saveMigration').disabled, false);
  await get('saveMigration').onclick();
  const raw = await download.text();
  assert.doesNotMatch(raw, /partialChoice/);
  const [ready, blocked] = await restoreQueue(new File([raw], 'queue.json'));
  assert.equal(ready.script, button);
  assert.equal(blocked.script, '');
  assert.match(blocked.migrationGap, /Script.mts:2/);
  assert.ok(blocked.uftProof);
});

test('reviewed exit handoff includes source links and remains exportable after staging', async t => {
  const { exitMigration } = await import('../runner/step-syntax.mjs');
  const { get, apps, state } = dialog(t);
  const app = { target: 'app:lab', kind: 'windows', profiles: [{ id: 'reader', method: 'existing' }] };
  apps.push(app);
  await get('migrate').onclick();
  get('migrationTarget').value = app.target;
  await get('migrationTarget').onchange();
  const script = 'as reader: verified-exit lab @id:Canvas within 5s row 2';
  const source = 'Start/Script.mts · row 2';
  const sourceMap = [
    'Start/Script.mts:1 RunAction',
    ...exitTrace(i => 'Check/Script.mts:' + (i + 1), 3, 5),
    'Check/Script.mts:7 ' + script,
  ];
  const input = get('migrationFiles');
  input.files = [new File([saveQueue([{
    source, script, sourceMap: sourceMap.join('\n'),
    title: 'Unverified title', prerequisites: 'Unverified setup',
    steps: 'Approved rows: 99', expected: 'Unverified result', reviewed: true,
  }])], 'queue.json')];
  await input.onchange({ target: input });
  const preview = get('casePreview').innerHTML;
  assert.ok(preview.includes(sourceMap.join('\n')));
  assert.ok(preview.includes('Expected: ' + script));
  assert.doesNotMatch(preview, /Unverified|rows: 99/);
  assert.equal(get('caseEdit').readOnly, true);
  assert.equal(get('planBatches').disabled, true);
  get('reviewCase').onclick();
  get('nextBatch').onclick();
  await get('applyBatch').onclick();
  const entries = [{ source, scenario: script, sourceMap }];
  assert.deepEqual(state.applied, [[script, true, app, entries]]);
  const [text, , , migration] = state.applied[0];
  assert.deepEqual(exitMigration(text, migration), [
    { ...entries[0], originalRows: null, importedRows: 3, approvedRows: 1, row: 2 },
  ]);
  assert.equal(exitMigration(text.replace('5s', '6s'), migration), null);
  assert.equal(exitMigration(text, [{ ...entries[0], sourceMap: [] }]), null);
  await get('migrate').onclick();
  assert.equal(get('planBatches').disabled, true);
  assert.equal(get('saveManifest').disabled, false);
  await get('saveManifest').onclick();
  assert.deepEqual(state.downloads, ['qa-migration-manifest.json']);
});
