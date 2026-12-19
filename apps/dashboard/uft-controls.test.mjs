import test from 'node:test';
import { sessionMap, combineMaps, windowsDecision } from '../api/navigation.mjs';
import assert from 'node:assert/strict';
import { readUft as importFolder, verifiedControls } from './uft.js';
import { restoreQueue, saveQueue, classify, planManifest, sealReview } from './migration-cases.js';

const button = automationId => ({ automationId, controlType: 'Button', enabled: true, sensitive: false, treeUnique: true });
const inventory = (controls, windowPath) => ({
  target: 'desktop', kind: 'windows', inventories: [{ id: 'sample' }],
  scan: { native: true, surface: 'windows', screens: [{ provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false, windowPath, controls }] },
});
const approved = inventory([
  ...'applyChanges first second alternate nested outer submit firstId secondId thirdId fourthId thirdIdMiddleEnd'.split(' ').map(button),
  ...['Button', 'Edit', 'RadioButton', 'Tab', 'ComboBox'].map(controlType => ({
    automationId: 'field' + controlType, controlType, enabled: true, sensitive: false, treeUnique: true,
  })),
  { ...button('entry'), controlType: 'Edit' }, { ...button('tabs'), controlType: 'Tab' },
]);
const readUft = (files, csv, aliases, bindings, review) => importFolder(files, csv, aliases, bindings, review, approved);

const data = new File(['Status\nActive\nIdle'], 'states.csv');
const check = 'SwfWindow("Panel").SwfButton("Local Caption").CheckProperty "text", DataTable("Status")';
const file = (path, text) => Object.assign(new File([text], path.split('/').at(-1)), {
  webkitRelativePath: 'Batch/' + path,
});
const script = (text = check, project = 'East') => file(project + '/Action0/Script.mts', text);
const approve = (site, automationId = 'applyChanges') =>
  ({ site, automationId, controlType: 'Button', confirmed: true });
const runSingle = (files, review) => readUft(files, new File(['Status\nActive'], 'one.csv'), {}, '', review);
const run = (files, review) => readUft(files, data, {}, '', review);

test('offline reviews are local to the exact selection and line, with strict queue checkpoints', async () => {
  const binary = file('East/layout.tsr', 'opaque');
  binary.arrayBuffer = () => assert.fail('Binary repository read');
  const sites = [];
  const { cases } = await run([
    script('RepositoriesCollection.Add "layout.tsr"\n' + check), binary, script(check, 'West'),
  ], site => {
    sites.push(site);
    return approve(site, site.projectPath.includes('/East/') ? 'first' : 'second');
  });
  assert.deepEqual(sites.map(s => s.location), ['Batch/East/Action0/Script.mts:2', 'Batch/West/Action0/Script.mts:1']);
  const saved = saveQueue(cases);
  assert.doesNotMatch(saved, /Local Caption|opaque/);
  const restored = await restoreQueue(new File([saved], 'queue.json'));
  classify(restored, { kind: 'windows', target: 'desktop' }, await verifiedControls(restored, approved));
  assert.deepEqual(restored.map(item => item.script), ['first', 'second'].flatMap(id =>
    ['Active', 'Idle'].map(value => 'exact-button-text @id:' + id + ' = ' + value)));
  const source = planManifest('', restored).plans[0].sourceCases[0];
  assert.match(source.sourceMap.at(-2), /Script.mts:2 Reviewed control Button/);
  assert.ok(source.sourceMap.at(-1).endsWith(source.scenario));
  restored[0].script = restored[0].script.replace('exact-button-text', 'exact-name');
  await assert.rejects(restoreQueue(new File([saveQueue(restored)], 'queue.json')), /source map/);
});

test('reviewed calls preserve descriptor and alias evidence and reject changes during review', async () => {
  const call = 'RunAction "Inspect"';
  for (const change of ['none', 'caller', 'target', 'unreadable', 'descriptor', 'descriptor unreadable']) {
    const caller = script(call);
    const target = file('East/Action 1/Script.mts', check);
    const files = [caller, target, ...['One', 'Two'].map(name =>
      file('East/' + name + '.usr', '[Actions]\n[Inspect]=Action 1/Script.mts'))];
    const importing = readUft(files, data, { 'Batch/East/Action 1': ['Inspect'] }, '', site => {
      assert.equal(site.location, 'Batch/East/Action 1/Script.mts:1');
      if (change === 'descriptor') files[2].arrayBuffer = () =>
        new Blob(['[Actions]\n[Inspect]=Action 2/Script.mts']).arrayBuffer();
      if (change === 'descriptor unreadable') files[3].arrayBuffer = async () => { throw Error('withheld'); };
      if (change === 'caller') caller.arrayBuffer = () => new Blob([call + '\n' + call]).arrayBuffer();
      if (change === 'target') target.arrayBuffer = () => new Blob([check.replace('text', 'name')]).arrayBuffer();
      if (change === 'unreadable') target.arrayBuffer = async () => { throw Error('withheld'); };
      return approve(site);
    });
    if (change.startsWith('descriptor')) {
      await assert.rejects(importing, change === 'descriptor'
        ? /Source evidence changed during control review/ : /Review evidence is no longer readable/);
      continue;
    }
    if (change !== 'none') {
      await assert.rejects(importing, /^(Error: )?A (script changed during control review|reviewed script is no longer readable)\. Select the folder again\.$/);
      continue;
    }
    const { cases } = await importing;
    const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
    assert.deepEqual(restored, cases);
    assert.deepEqual(restored.map(item => item.script), ['Active', 'Idle'].map(value =>
      'exact-button-text @id:applyChanges = ' + value));
    for (const item of restored) {
      assert.equal(item.expected, item.script);
      assert.match(item.sourceMap, /One\.usr:2 automatic alias/);
      assert.match(item.sourceMap, /Two\.usr:2 automatic alias/);
      assert.match(item.sourceMap, /mapped via reviewed alias/);
      assert.match(item.sourceMap, /Action 1\/Script\.mts:1 Reviewed control Button/);
    }
  }
});

test('unconfirmed, wrong type, stale, sensitive and conflicting bindings stay blocked', async () => {
  let stale;
  await run([script()], site => (stale = approve(site)));
  for (const review of [
    undefined, () => stale, site => ({ ...approve(site), confirmed: false }),
    site => ({ ...approve(site), controlType: 'Edit' }), site => approve(site, 'secretValue'),
    site => approve(site, 'bad | click'), site => approve({ ...site, location: 'elsewhere' }),
  ]) {
    const { cases } = await run([script(check.replace('Local Caption', 'New Caption'))], review);
    assert.ok(cases.every(item => !item.script && item.migrationGap));
    assert.doesNotMatch(JSON.stringify(cases), /New Caption|secretValue|bad \| click/);
  }
  for (const text of [
    check.replace('Local Caption', 'Password'),
    'RepositoriesCollection.Add "absent.tsr"\n' + check,
    check.replace('"text"', '"unsupported"'),
    check + '\n' + check.replace('Local Caption', 'Another'),
    check.replace('SwfButton("Local Caption").CheckProperty "text", DataTable("Status")',
      'SwfEdit("automationid:=applyChanges").Click') + '\n' + check,
  ]) {
    const { cases } = await run([script(text)], site => approve(site));
    assert.ok(cases.every(item => !item.script && item.migrationGap));
    assert.doesNotMatch(JSON.stringify(cases), /Password|Local Caption/);
  }
});

test('each line needs its own review and every assertion retains its data dependency', async () => {
  const tab = 'SwfWindow("Panel").SwfTab("Pages").CheckProperty "selection", "Withheld"';
  const files = [script(check + '\n' + tab)];
  const review = site => site.type === 'Tab'
    ? { ...approve(site, 'tabs'), controlType: 'Tab' } : approve(site);
  const { cases } = await readUft(files, data, {}, 'East/Action0/Script.mts:2 = Status', review);
  assert.equal(cases[0].script, 'exact-button-text @id:applyChanges = Active | exact-tab-selection @id:tabs = Active');
  assert.equal(cases[0].expected, cases[0].script.replace(' | ', '\n'));
  assert.doesNotMatch(saveQueue(cases), /Withheld|Pages/);
  const unbound = await run(files, review);
  assert.equal(unbound.cases[0].script, '');
  assert.match(unbound.cases[0].migrationGap, /Unbound checkpoint/);
  const repeated = await run([script(check + '\n' + check)], site =>
    approve(site, site.location.endsWith(':1') ? 'first' : 'second'));
  assert.ok(repeated.cases.every(item => !item.script && /Conflicting/.test(item.migrationGap)));
});

test('a shared action cannot borrow a private control review', async () => {
  const call = 'RunAction "Shared/Inspect"';
  const { cases } = await run([script(call), script(call, 'West'), file('Shared/Inspect/Script.mts', check)],
    () => assert.fail('Shared control offered for private approval'));
  assert.ok(cases.every(item => !item.script && /Missing, ambiguous/.test(item.migrationGap)));
});

test('offline loads must be accounted for in their own action and before review', async () => {
  const first = 'RepositoriesCollection.Add "layout.tsr"';
  const second = 'RepositoriesCollection.Add "other.bdb"';
  const assets = [file('East/layout.tsr', 'opaque'), file('East/other.bdb', new Uint8Array([0xff, 0, 1]))];
  for (const [body, child, line] of [
    [[first, second, check], '', 'Action0/Script.mts:1'],
    [[first, check, second], '', 'Action0/Script.mts:3'],
    [[first, 'RunAction "Inspect"'], check, 'Action0/Script.mts:1'],
    [['RunAction "Inspect"', check], second, 'Inspect/Script.mts:1'],
  ]) {
    const files = [script(body.join('\n')), ...assets];
    if (child) files.push(file('East/Inspect/Script.mts', child));
    const { cases } = await run(files, site => approve(site));
    for (const item of cases) {
      assert.equal(item.script, '');
      assert.ok(item.migrationGap.includes(line + ' — Unsupported repository'), item.migrationGap);
    }
  }
  const { cases } = await run([script([first, check, second, check].join('\n')), ...assets], site => {
    assert.equal(site.repositoryLoad, 'East/Action0/Script.mts:' + (site.location.endsWith(':2') ? 1 : 3));
    return approve(site);
  });
  assert.ok(cases.every(item => item.script && item.expected.split('\n').length === 2));
});

test('malformed inline XML cannot fall back to a reviewed control', async () => {
  for (const ext of ['tsr', 'bdb']) {
    const { cases } = await run([
      script('RepositoriesCollection.Add "layout.' + ext + '"\n' + check),
      file('East/layout.' + ext, '  <!DOCTYPE ObjectRepository><ObjectRepository/>'),
    ], () => assert.fail('Invalid XML offered for review'));
    assert.ok(cases.every(item => !item.script && /Unsupported repository/.test(item.migrationGap)));
  }
});

function oversizedPair(t, ext, operation) {
  const { tree } = repositoryTree(t);
  const path = 'layout.' + ext;
  const original = file('East/' + path, new Uint8Array(2_000_001));
  const reads = t.mock.fn(() => { throw Error(); });
  original.slice = original.arrayBuffer = reads;
  const sidecar = tree(path + '.xml', [['Panel', 'shell'], ['Local Caption', 'applyChanges']]);
  const action = script('RepositoriesCollection.Add "' + path + '"\n' + operation);
  return { files: [action, original, sidecar], reads };
}

for (const ext of ['tsr', 'bdb']) {
  test(`ordinary ${ext} imports use the selected XML without reading the oversized binary`, async t => {
    const { files, reads } = oversizedPair(t, ext, check.replace(/CheckProperty.*/, 'Click'));
    const { cases } = await importFolder(files);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(cases.length, 1);
    assert.match(cases[0].sourceMap, /:2 click @scope:shell\/applyChanges/);
  });

  test(`review rejects an oversized ${ext} companion even with a valid export`, async t => {
    const { files, reads } = oversizedPair(t, ext, check);
    const review = t.mock.fn();
    const { cases } = await readUft(files, undefined, {}, '', review);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(review.mock.callCount(), 0);
    assert.equal(cases.length, 1);
    assert.equal(cases[0].script, '');
    assert.match(cases[0].migrationGap, /Unsupported repository/);
  });

  test(`ordinary ${ext} sidecar imports preserve exact checkpoints beside oversized binaries`, async t => {
    const { files, reads } = oversizedPair(t, ext, check);
    const { cases } = await importFolder(files, data);
    assert.equal(reads.mock.callCount(), 0);
    assert.deepEqual(cases.map(item => item.script), ['Active', 'Idle'].map(value =>
      'exact-button-text @scope:shell/applyChanges = ' + value));
  });
}

test('sidecars reject oversized originals before reading any bytes during review', async () => {
  for (const ext of ['tsr', 'bdb']) {
    const path = 'layout.' + ext;
    const original = file('East/' + path, new Uint8Array(2_000_001));
    let reads = 0;
    original.slice = original.arrayBuffer = () => { reads++; throw Error(); };
    const { cases } = await run([
      script('RepositoriesCollection.Add "' + path + '"\n' + check),
      original, file('East/' + path + '.xml', '<Repository/>'),
    ], () => assert.fail('Oversized repository offered for review'));
    assert.equal(reads, 0);
    assert.ok(cases.every(item => !item.script && /Unsupported repository/.test(item.migrationGap)));
  }
});

test('ordinary bdb imports reject changes to either the control or its window', async t => {
  const { tree } = repositoryTree(t);
  const action = script('RepositoriesCollection.Add "layout.bdb"\n' + check.replace(/CheckProperty.*/, 'Click'));
  const inline = tree('layout.bdb', [['Panel', 'shell'], ['Local Caption', 'first']]);
  for (const [windowId, controlId] of [['other', 'first'], ['shell', 'second'], ['shell', 'first']]) {
    const sidecar = tree('layout.bdb.xml', [['Panel', windowId], ['Local Caption', controlId]]);
    const { cases: [item] } = await importFolder([action, inline, sidecar]);
    if (windowId === 'shell' && controlId === 'first') {
      assert.match(item.sourceMap, /:2 click @scope:shell\/first/);
    } else {
      assert.match(item.migrationGap, /Unsupported repository/);
      assert.doesNotMatch(item.sourceMap, /click @scope/);
    }
  }
});

test('ordinary bdb imports never redirect an inline checkpoint through a sidecar', async t => {
  const { tree } = repositoryTree(t);
  const action = script('RepositoriesCollection.Add "layout.bdb"\n' + check);
  const mapping = id => [['Panel', 'shell'], ['Local Caption', id]];
  const inline = tree('layout.bdb', mapping('first'));
  const baseline = await importFolder([action, inline], data);
  const expected = ['Active', 'Idle'].map(value => 'exact-button-text @scope:shell/first = ' + value);
  assert.deepEqual(baseline.cases.map(item => item.script), expected);
  const conflicting = tree('layout.bdb.xml', mapping('second'));
  const { cases } = await importFolder([action, conflicting, inline], data);
  assert.equal(cases.length, 2);
  for (const item of cases) {
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Unsupported repository/);
    assert.doesNotMatch(item.sourceMap, /shell\/second/);
  }
  const matching = tree('layout.bdb.xml', mapping('first'));
  for (const original of [inline, file('East/layout.bdb', 'opaque')]) {
    const result = await importFolder([action, original, matching], data);
    assert.deepEqual(result.cases.map(item => item.script), expected);
  }
});

test('a sidecar cannot shadow different inline repository evidence', async () => {
  const xml = id => '<ObjectRepository><Object Name="Local Caption"><Description>' +
    '<Property Name="AutomationId"><Value>' + id + '</Value></Property>' +
    '</Description></Object></ObjectRepository>';
  for (const ext of ['tsr', 'bdb']) {
    const { cases } = await run([
      script('RepositoriesCollection.Add "layout.' + ext + '"\n' + check),
      file('East/layout.' + ext, xml('original')),
      file('East/layout.' + ext + '.xml', xml('replacement')),
    ], () => assert.fail('Conflicting exports offered for review'));
    assert.ok(cases.every(item => !item.script && /Unsupported repository/.test(item.migrationGap)));
  }
});

test('removing queue metadata cannot unlock a workflow or drop its first assertion', async () => {
  const { cases: [item] } = await runSingle([script(check + '\n' + check)], site => approve(site));
  assert.equal(item.expected.split('\n').length, 2);
  const shortened = item.script.split(' | ')[1];
  const altered = { ...item, script: shortened };
  delete altered.sourceMap;
  const restore = entry => restoreQueue(new File([saveQueue([entry])], 'queue.json'));
  await assert.rejects(restore(altered), /source map/);
  delete altered.migrationGap;
  await assert.rejects(restore(altered), /source map/);
  await assert.rejects(restore({ ...item, migrationGap: 'blocked', script: shortened }), /source map/);
  await assert.rejects(restore({ ...item, expected: shortened }), /source map/);
});

test('review preserves case-sensitive explicit IDs alongside logical bindings', async () => {
  const explicit = id => check.replace('Local Caption', 'automationid:=' + id);
  const files = [script([explicit('Open'), explicit('open'), check].join('\n'))];
  const { cases } = await run(files, site => {
    assert.match(site.location, /:3$/);
    return approve(site);
  });
  const [item] = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
  assert.equal(item.script, ['Open', 'open', 'applyChanges']
    .map(id => 'exact-button-text @id:' + id + ' = Active').join(' | '));
});

test('queue review type must match the operation at the reviewed line', async () => {
  const body = [
    'SwfEdit("Entry").Set DataTable("Status")',
    'SwfRadioButton("Choice").Set',
    'SwfComboBox("List").Select DataTable("Status")',
    'SwfTab("Pages").CheckProperty "selection", DataTable("Status")',
    'SwfButton("Local Caption").CheckProperty "text", DataTable("Status")',
  ].map(call => 'SwfWindow("Panel").' + call).join('\n');
  const { cases: [item] } = await runSingle([script(body)], site =>
    ({ ...approve(site, 'field' + site.type), controlType: site.type }));
  const restore = trace => restoreQueue(new File([saveQueue([{ ...item, steps: trace, sourceMap: trace }])], 'queue.json'));
  assert.ok(item.script, item.migrationGap);
  assert.equal((await restore(item.sourceMap))[0].script, item.script);
  for (const type of ['Edit', 'RadioButton', 'ComboBox', 'Tab', 'Button']) {
    const trace = item.sourceMap.replace('Reviewed control ' + type, 'Reviewed control CheckBox');
    assert.notEqual(trace, item.sourceMap);
    await assert.rejects(restore(trace), /source map/);
  }
});

test('queue restoration checks control types across steps sharing a selector', async () => {
  const edit = 'SwfWindow("Panel").SwfEdit("Entry").Set DataTable("Status")';
  const { cases: [item] } = await runSingle([script([check, edit, check].join('\n'))], site =>
    ({ ...approve(site, site.type === 'Edit' ? 'entry' : 'submit'), controlType: site.type }));
  const restore = entry => restoreQueue(new File([saveQueue([entry])], 'queue.json'));
  assert.ok(item.script, item.migrationGap);
  assert.equal((await restore(item))[0].script, item.script);
  for (const omit of [null, 'Button', 'Edit']) {
    const trace = item.sourceMap.replaceAll('@id:entry', '@id:submit').split('\n')
      .filter(line => !line.endsWith('Reviewed control ' + omit)).join('\n');
    await assert.rejects(restore({ ...item, sourceMap: trace, steps: trace,
      script: item.script.replaceAll('@id:entry', '@id:submit') }), /source map/);
  }
  // A click alone does not imply a type, but the two reviews must agree.
  const clicks = await runSingle([script('SwfWindow("Panel").SwfButton("Local Caption").Click\n' + check)],
    site => approve(site));
  const original = clicks.cases[0];
  assert.ok(original.script, original.migrationGap);
  const trace = original.sourceMap.replace('Reviewed control Button', 'Reviewed control Edit');
  await assert.rejects(restore({ ...original, steps: trace, sourceMap: trace }), /source map/);
});

test('duplicate properties, split literals and sibling values reserve every ID against unrelated reviews', async () => {
  // Supply the DOM shape for a flat export in Node, which lacks DOMParser.
  const objects = ['Other', 'Valid', 'Multiple'].map(name => ({ getAttribute: () => name }));
  const owners = [objects[0], objects[0], objects[1], objects[2]];
  const properties = ['firstId', 'secondId', 'validId', 'thirdId'].map((nodeValue, index) => {
    const text = { nodeType: 3, nodeValue };
    const value = { localName: 'Value', childNodes: [text], firstChild: text, hasAttribute: () => false };
    return {
      getAttribute: () => 'AutomationId',
      parentElement: { localName: 'Description', parentElement: owners[index] },
      firstElementChild: value, childNodes: [value],
    };
  });
  const extra = { nodeType: 4, nodeValue: 'fourthId' };
  const sibling = { localName: 'Value', firstChild: extra, childNodes: [extra] };
  properties[3].firstElementChild.nextElementSibling = sibling;
  properties[3].childNodes.push(sibling);
  const split = properties[3].firstElementChild;
  split.childNodes.push({ nodeType: 4, nodeValue: 'Middle' }, { nodeType: 3, nodeValue: 'End' });
  const original = globalThis.DOMParser;
  globalThis.DOMParser = class {
    parseFromString() {
      return {
        querySelector: () => null,
        getElementsByTagNameNS: (_, name) => name === 'Object' ? objects : properties,
      };
    }
  };
  try {
    const files = [script('RepositoriesCollection.Add "layout.tsr"\n' + check),
      file('East/layout.tsr', '<ObjectRepository/>')];
    const clean = await run(files, site => approve(site));
    assert.ok(clean.cases[0].script);
    for (const path of ['layout.tsr', 'layout.tsr.xml', 'layout.xml']) {
      const exportFile = file('East/' + path, '<ObjectRepository/>');
      const load = 'RepositoriesCollection.Add "' + path.replace('.tsr.xml', '.tsr') + '"';
      const input = [script(load + '\n' + check), exportFile];
      assert.ok((await runSingle(input, site => approve(site))).cases[0].script);
      await assert.rejects(runSingle(input, site => {
        exportFile.arrayBuffer = () => new Blob([
          '<ObjectRepository><Object Name="Local Caption"><Description><Property Name="AutomationId">' +
          '<Value>conflictingTarget</Value></Property></Description></Object></ObjectRepository>',
        ]).arrayBuffer();
        return approve(site);
      }), /Source evidence changed during control review/);
    }
    for (const id of ['firstId', 'secondId', 'thirdId', 'fourthId', 'thirdIdMiddleEnd']) {
      const { cases } = await run(files, site => approve(site, id));
      for (const item of cases) {
        assert.equal(item.script, '');
        assert.match(item.migrationGap, /conflicts with repository/);
      }
    }
  } finally {
    if (original === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = original;
  }
});

test('unknown trace records cannot conceal an earlier checkpoint', async () => {
  const { cases: [item] } = await runSingle([script(check + '\n' + check)], site => approve(site));
  const last = item.script.split(' | ')[1];
  for (const replacement of ['unknown', 'Repository']) {
    const trace = item.sourceMap.replace(/exact-button-text .+/, replacement);
    const altered = { ...item, steps: trace, sourceMap: trace, script: last, expected: last };
    await assert.rejects(restoreQueue(new File([saveQueue([altered])], 'queue.json')), /source map/);
  }
});

test('legacy action metadata round-trips but unknown steps cannot disappear', async () => {
  const explicit = check.replace('Local Caption', 'automationid:=applyChanges');
  const { cases: [item] } = await runSingle([
    script('RunAction "Inspect"'),
    file('East/flow.usr', '[Actions]\nInspect=Action1/Script.mts'),
    file('East/Action1/Script.mts', explicit + '\n' + explicit),
  ]);
  const restore = entry => restoreQueue(new File([saveQueue([entry])], 'queue.json'), () => true);
  assert.match(item.sourceMap, /mapped via .*automatic alias/);
  assert.equal((await restore(item))[0].expected.split('\n').length, 2);
  const last = item.script.split(' | ')[1];
  const trace = item.sourceMap.replace('exact-button-text', 'unknown');
  await assert.rejects(restore({ ...item, steps: trace, sourceMap: trace, script: last, expected: last }), /source map/);
});

const restoreCases = (cases, confirm) => restoreQueue(new File([saveQueue(cases)], 'queue.json'), confirm);

test('queued reviewed clicks keep their exact Windows targets during decision inspection', async () => {
  for (const scoped of [false, true]) {
    for (const [kind, controlType, role] of [
      ['SwfButton', 'Button', 'button'], ['SwfEdit', 'Edit', 'input'], ['WinStatic', 'Text', 'text'],
    ]) {
      const root = scoped ? 'automationid:=shell' : 'Panel';
      const prefix = scoped ? '@scope:shell/' : '@id:';
      const click = `SwfWindow("${root}").${kind}("Local Target").Click`;
      const target = { ...button('item'), controlType, role, selector: '@id:item' };
      const other = { ...button('alternate'), name: 'Other', role: 'button', selector: '@id:alternate' };
      const { cases } = await importFolder([script(click + '\n' + check.replace('Panel', root))],
        data, {}, '', site => ({ ...approve(site, site.location.endsWith(':1') ? 'item' : 'alternate'),
          controlType: site.type }), inventory([target, other], ['shell']));
      const [item] = await restoreCases(cases);
      assert.equal(item.script, `click ${prefix}item | exact-button-text ${prefix}alternate = Active`, item.migrationGap);
      const step = item.script.split(' | ')[0];
      const driver = { snapshot: async () => ({ backend: 'uia3', controls: [target, other] }) };
      assert.equal(await windowsDecision(driver, step), null);
    }
  }
});
const verifyAgainst = originals => (source, trace) =>
  originals.some(item => item.source === source && item.sourceMap === trace);
const withTrace = (item, trace) => ({ ...item, steps: trace, sourceMap: trace });
function changeTarget(item) {
  const change = text => text.replace('@id:applyChanges', '@id:alternate');
  return { ...withTrace(item, change(item.sourceMap)), script: change(item.script), expected: change(item.expected) };
}

test('queue reviews belong to the saved workflow and its private actions', async () => {
  const { cases: [item] } = await runSingle([script('RunAction "Inspect"'),
    file('East/Inspect/Script.mts', check)], site => approve(site));
  assert.ok((await restoreCases([item]))[0].script);
  await assert.rejects(restoreCases([{ ...item, source: item.source.replace('East/', 'West/') }]), /source map/);
  for (const path of ['West/', 'Eastward/', 'Shared/', 'East/../West/']) {
    const trace = item.sourceMap.replaceAll('East/Inspect/', path + 'Inspect/');
    await assert.rejects(restoreCases([withTrace(item, trace)]), /source map/);
  }
});

test('one reviewed source line keeps its target across calls and rows', async () => {
  const { cases: [first, second] } = await run([script('RunAction "Inspect"\nRunAction "Inspect"'),
    file('East/Inspect/Script.mts', check)], site => approve(site));
  assert.equal((await restoreCases([first, second]))[0].expected.split('\n').length, 2);
  await assert.rejects(restoreCases([changeTarget(first), second]), /source map/);
  const changed = changeTarget(first);
  const omitted = changed.sourceMap.replace(/^.* Reviewed control Button\n/m, '');
  await assert.rejects(restoreCases([withTrace(changed, omitted), second]), /source map/);
  const { cases } = await run([script()], site => approve(site));
  await assert.rejects(restoreCases([cases[0], changeTarget(cases[1])]), /source map/);
});

test('restored offline references consume one earlier load in the same action per visit', async () => {
  const { cases: [item] } = await runSingle([script('RunAction "Inspect"\nRunAction "Inspect"'),
    file('East/Inspect/Script.mts', 'RepositoriesCollection.Add "layout.tsr"\n' + check),
    file('East/layout.tsr', 'opaque')], site => approve(site));
  assert.ok((await restoreCases([item]))[0].script);
  const trace = item.sourceMap;
  const load = 'East/Inspect/Script.mts:1';
  const marker = load + ' Offline repository\n';
  const second = trace.lastIndexOf(marker);
  assert.ok(second > trace.indexOf(marker));
  for (const altered of [
    trace.replace('for load ' + load, 'for load East/Inspect/Script.mts:9'),
    trace.replace(' for load ' + load, ''),
    trace.replace(marker, ''),
    trace.replaceAll(load, 'East/Other/Script.mts:1'),
    trace.replaceAll(load, 'East/Inspect/Script.mts:3'),
    trace.slice(0, second) + trace.slice(second + marker.length),
  ]) await assert.rejects(restoreCases([withTrace(item, altered)]), /source map/);
});

test('a folder-root workflow cannot claim a nested project or shared review', async () => {
  const { cases } = await run([
    file('Action0/Script.mts', 'RunAction "Inspect"'),
    file('Inspect/Script.mts', check), script(),
  ], site => approve(site, site.projectPath.includes('/East/') ? 'nested' : 'outer'));
  assert.equal((await restoreCases(cases)).length, 4);
  const outer = cases[0];
  for (const prefix of ['East/', 'Shared/']) {
    const trace = outer.sourceMap.replaceAll('Inspect/Script.mts', prefix + 'Inspect/Script.mts');
    assert.notEqual(trace, outer.sourceMap);
    await assert.rejects(restoreCases([withTrace(outer, trace), ...cases.slice(1)]), /source map/);
  }
});

test('separate folder selections retain independent reviews at identical relative sites', async () => {
  const select = async id => (await run([script()], site => approve(site, id))).cases;
  const first = await select('applyChanges');
  const second = await select('alternate');
  const combined = [first[0], second[0], first[1], second[1]];
  const restored = await restoreCases(await restoreCases(combined));
  assert.deepEqual(restored.map(item => item.script), [
    'exact-button-text @id:applyChanges = Active', 'exact-button-text @id:alternate = Active',
    'exact-button-text @id:applyChanges = Idle', 'exact-button-text @id:alternate = Idle',
  ]);
  assert.equal(restored[0].uftImportId, restored[2].uftImportId);
  assert.notEqual(restored[0].uftImportId, restored[1].uftImportId);
  await assert.rejects(restoreCases([...restored.slice(0, 2), changeTarget(restored[2]), restored[3]]), /source map/);
  for (const index of [0, 1, 2, 3]) {
    const queue = JSON.parse(saveQueue(restored));
    queue.cases.splice(index, 1);
    queue.selections.splice(index, 1);
    await assert.rejects(restoreQueue(new File([JSON.stringify(queue)], 'partial.json'), () => true), /source map/);
  }
  await assert.rejects(restoreCases([first[0], first[0]]), /source map/);
  await assert.rejects(restoreCases([first[1], first[0]]), /source map/);
  const missing = { ...restored[2] };
  delete missing.uftImportId;
  await assert.rejects(restoreCases([missing]), /source map/);
});

test('a nested project from another selection cannot claim an existing private action', async () => {
  const outer = await run([file('Action0/Script.mts', 'RunAction "East/Inspect"'),
    file('East/Inspect/Script.mts', check)], site => approve(site));
  const inner = await run([script()], site => approve(site));
  const restored = await restoreCases([...outer.cases, ...inner.cases]);
  assert.ok(restored.every(item => item.script), restored[0].migrationGap);
});

test('independent source requirements reject coordinated queue edits even across all rows', async () => {
  const name = check.replace('"text"', '"acc_name"');
  const { cases } = await run([script(check + '\n' + name)], site => approve(site));
  const restored = await restoreCases(await restoreCases(cases));
  assert.equal(restored[0].expected, 'exact-button-text @id:applyChanges = Active\nexact-name @id:applyChanges = Active');
  const rewrite = (item, change) => {
    const altered = { ...item };
    for (const key of ['script', 'expected', 'steps', 'sourceMap']) altered[key] = change(item[key]);
    return altered;
  };
  for (const change of [
    text => text.replaceAll('exact-button-text', 'exact-name'),
    text => text.replaceAll('exact-name', 'exact-button-text'),
    text => text.replaceAll('applyChanges', 'otherTarget'),
    text => text.replaceAll('Active', 'Different'),
  ]) {
    const altered = restored.map(item => rewrite(item, change));
    await assert.rejects(restoreCases([altered[0]]), /source map/);
    await assert.rejects(restoreCases(altered), /source map/);
  }
  const shortened = restored.map(item => ({
    ...withTrace(item, item.sourceMap.split('\n').slice(2).join('\n')),
    script: item.script.split(' | ')[1],
    expected: item.expected.split('\n')[1],
  }));
  await assert.rejects(restoreCases(shortened), /source map/);
  delete restored[0].uftRequirements;
  await assert.rejects(restoreCases(restored), /source map/);
});

test('offline load provenance survives coordinated edits to every visit and row', async () => {
  const { cases } = await run([script('RunAction "Inspect"\nRunAction "Inspect"'),
    file('East/Inspect/Script.mts', 'RepositoriesCollection.Add "layout.tsr"\n' + check),
    file('East/layout.tsr', 'opaque')], site => approve(site));
  const restored = await restoreCases(cases);
  const altered = restored.map(item => {
    assert.equal(item.sourceMap.match(/ Offline repository/g).length, 2);
    return withTrace(item, item.sourceMap.replace(/^.* Offline repository\n/gm, '')
      .replace(/ for load .+$/gm, ''));
  });
  await assert.rejects(restoreCases(altered), /source map/);
});

test('removing all review fields cannot downgrade a workflow to a legacy import', async () => {
  const { cases } = await run([script(check + '\n' + check.replace('"text"', '"acc_name"'))], site => approve(site));
  const legacy = await run([script(check.replace('Local Caption', 'automationid:=other'), 'West')]);
  const saved = JSON.parse(saveQueue([...legacy.cases, ...cases]));
  const restore = queue => restoreQueue(new File([JSON.stringify(queue)], 'queue.json'), verifyAgainst(legacy.cases));
  assert.equal((await restore(saved)).length, 4);
  for (const dropFirst of [false, true]) {
    const queue = structuredClone(saved);
    for (const item of queue.cases.slice(2)) {
      delete item.uftImportId;
      delete item.uftRequirements;
      const steps = item.sourceMap.split('\n').filter(line => !line.includes(' Reviewed control '));
      assert.equal(steps.length, 2);
      if (dropFirst) {
        steps.shift();
        item.script = item.script.split(' | ')[1];
        item.expected = item.expected.split('\n')[1];
      }
      item.sourceMap = item.steps = steps.join('\n');
    }
    await assert.rejects(restore(queue), /source map/);
    await assert.rejects(restoreCases(queue.cases.slice(2)), /source map/);
  }
});

test('a saved selection remains required even when the case title changes', async () => {
  const { cases } = await run([script()], site => approve(site));
  const queue = JSON.parse(saveQueue(cases));
  const restore = data => restoreQueue(new File([JSON.stringify(data)], 'queue.json'));
  await assert.rejects(restore({ ...queue, selections: [] }), /source map/);
  for (const item of queue.cases) {
    item.title = 'UFT Windows workflow';
    delete item.uftImportId;
    delete item.uftRequirements;
    item.steps = item.sourceMap = item.sourceMap.split('\n').at(-1);
  }
  await assert.rejects(restore(queue), /source map/);
});

test('editing requirements along with all saved representations cannot renew a review', async () => {
  const { cases } = await run([script(check + '\n' + check.replace('"text"', '"name"'))], site => approve(site));
  const saved = saveQueue(cases);
  const restore = raw => restoreQueue(new File([raw], 'queue.json'));
  await assert.rejects(restore(saved.replaceAll('applyChanges', 'alternate')), /source map/);
  const queue = JSON.parse(saved);
  for (const item of queue.cases) {
    item.sourceMap = item.steps = item.sourceMap.split('\n').slice(2).join('\n');
    item.expected = item.script = item.script.split(' | ')[1];
    item.uftRequirements = JSON.stringify(JSON.parse(item.uftRequirements).slice(1));
  }
  await assert.rejects(restore(JSON.stringify(queue)), /source map/);
  await assert.rejects(restoreCases(queue.cases), /source map/);
  const [first, second] = cases;
  await assert.rejects(restoreCases([{ ...first, uftProof: second.uftProof }, second]), /source map/);
  delete first.uftProof;
  await assert.rejects(restoreCases([first, second]), /source map/);
});

test('generic operations respect reviewed types in either order before saving', async () => {
  const click = 'SwfWindow("Panel").SwfObject("automationid:=tabs").Click';
  const tab = 'SwfWindow("Panel").SwfTab("Pages").CheckProperty "selection", DataTable("Status")';
  const end = check.replace('Local Caption', 'automationid:=finish');
  const review = site => ({ ...approve(site, 'tabs'), controlType: 'Tab' });
  for (const steps of [[click, tab], [tab, click, end]]) {
    const { cases } = await run([script(steps.join('\n'))], review);
    for (const item of await restoreCases(cases)) {
      assert.equal(item.script, '');
      assert.match(item.migrationGap, /Conflicting control type/);
    }
  }
  const { cases } = await importFolder([script(click + '\n' + check)], data, {}, '',
    site => approve(site, 'tabs'), inventory([button('tabs')]));
  assert.match((await restoreCases(cases))[0].script, /^click @id:tabs \| exact-button-text @id:tabs/);
});

test('unsigned UFT workflows cannot restore coordinated edits in either queue format', async () => {
  const { cases } = await run([script(check + '\n' + check.replace('"text"', '"name"'))], site => approve(site));
  const ordinary = await run([script(check.replace('Local Caption', 'automationid:=other'), 'West')]);
  const saved = JSON.parse(saveQueue([...ordinary.cases, ...cases]));
  for (const change of ['drop checkpoint', 'replace target', 'drop and replace']) {
    const queue = structuredClone(saved);
    for (const [index, item] of queue.cases.entries()) {
      if (index < ordinary.cases.length) continue;
      queue.selections[index] = null;
      delete item.uftImportId;
      delete item.uftRequirements;
      delete item.uftProof;
      item.title = 'UFT Windows workflow';
      const trace = item.sourceMap.split('\n').filter(line => !line.includes(' Reviewed control '));
      assert.equal(trace.length, 2);
      if (change !== 'replace target') trace.shift();
      if (change !== 'drop checkpoint') trace.forEach((line, i) => { trace[i] = line.replace('applyChanges', 'alternate'); });
      item.steps = item.sourceMap = trace.join('\n');
      const steps = item.steps.split('\n').map(line => line.slice(line.indexOf(' ') + 1));
      item.script = steps.join(' | ');
      item.expected = steps.join('\n');
    }
    const restore = data => restoreQueue(new File([JSON.stringify(data)], 'queue.json'));
    await assert.rejects(restore(queue), /source map/);
    await assert.rejects(restore({ format: 'qa-buddy-migration-1', cases: queue.cases.slice(ordinary.cases.length) }), /source map/);
    for (const [index, item] of queue.cases.entries()) {
      if (index < ordinary.cases.length) continue;
      item.source = item.source.replace(/ · reviewed controls$/, '');
      assert.equal(item.source, ordinary.cases[index - ordinary.cases.length].source.replace('West/', 'East/'));
    }
    await assert.rejects(restore(queue), /source map/);
    await assert.rejects(restore({ format: 'qa-buddy-migration-1', cases: queue.cases.slice(ordinary.cases.length) }), /source map/);
    const unmarked = JSON.parse(JSON.stringify(queue).replaceAll('#review', ''));
    await assert.rejects(restore(unmarked), /source map/);
    await assert.rejects(restore({
      format: 'qa-buddy-migration-1', cases: unmarked.cases.slice(ordinary.cases.length),
    }), /source map/);
    if (change === 'drop checkpoint') {
      const moved = JSON.parse(JSON.stringify(queue).replaceAll('East/', 'Moved/'));
      await assert.rejects(restore(moved), /source map/);
      await assert.rejects(restore({
        format: 'qa-buddy-migration-1', cases: moved.cases.slice(ordinary.cases.length),
      }), /source map/);
    }
  }
});

test('explicit imports remain executable after reopening without Web Crypto', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    const explicit = script(check.replace('Local Caption', 'automationid:=advance'));
    for (const reviewer of [undefined, () => assert.fail('Unexpected control review')]) {
      const { cases } = await run([explicit], reviewer);
      assert.equal(JSON.parse(saveQueue(cases)).format, 'qa-buddy-migration-1');
      await assert.rejects(restoreCases(cases), /source map/);
      await assert.rejects(restoreCases(cases, verifyAgainst([])), /source map/);
      const reopened = await restoreCases(cases, verifyAgainst(cases));
      assert.deepEqual(reopened, cases);
      classify(reopened, { kind: 'windows' });
      assert.deepEqual(reopened.map(item => item.status), ['Ready', 'Ready']);
      assert.deepEqual(planManifest('', reopened).plans[0].sourceCases.map(item => item.scenario),
        cases.map(item => item.script));
      for (const item of cases) {
        assert.match(item.script, /^exact-button-text @id:advance = /);
        assert.equal(item.uftProof, undefined);
        assert.equal(item.uftImportId, undefined);
        assert.equal(item.uftRequirements, undefined);
      }
    }
  } finally {
    Object.defineProperty(globalThis, 'crypto', descriptor);
  }
});

test('mixed selections verify explicit and reviewed workflows independently', async () => {
  const explicit = script(check.replace('Local Caption', 'automationid:=nextStep'), 'West');
  const { cases } = await run([script(), explicit], site => approve(site));
  const saved = JSON.parse(saveQueue(cases));
  assert.deepEqual(saved.selections, [cases[0].uftImportId, cases[0].uftImportId, null, null]);
  assert.ok(cases.slice(0, 2).every(item => item.uftProof));
  assert.ok(cases.slice(2).every(item => !Object.hasOwn(item, 'uftProof')));
  await assert.rejects(restoreCases(cases), /source map/);
  await assert.rejects(restoreCases(cases, verifyAgainst([])), /source map/);
  const restored = await restoreCases(cases, verifyAgainst(cases.slice(2)));
  assert.deepEqual(restored, cases);
  assert.equal(JSON.parse(saveQueue(restored.slice(2))).format, 'qa-buddy-migration-1');
  delete saved.cases[0].uftProof;
  await assert.rejects(restoreQueue(new File([JSON.stringify(saved)], 'mixed.json'), verifyAgainst(cases.slice(2))), /source map/);
});

function repositoryTree(t) {
  // Model XML object ancestry without a browser DOM.
  const scopedRun = (files, nested = false) => importFolder(files, data, {}, '', site => approve(site),
    inventory([button('applyChanges')], nested ? ['shell', 'pane'] : ['shell']));
  const exports = new Map();
  function tree(path, entries, parents = []) {
    const objects = [];
    const properties = entries.map(([name, nodeValue], index) => {
      const owner = { getAttribute: () => name, parentElement: objects[parents[index] ?? index - 1] };
      objects.push(owner);
      const text = { nodeType: 3, nodeValue };
      const value = { localName: 'Value', childNodes: [text], firstChild: text, hasAttribute: () => false };
      return {
        getAttribute: () => 'AutomationId',
        parentElement: { localName: 'Description', parentElement: owner },
        firstElementChild: value, childNodes: [value],
      };
    });
    const xml = '<Repository name="' + path + '"/>';
    exports.set(xml, {
      querySelector: () => null,
      getElementsByTagNameNS: (_, name) => name === 'Object' ? objects : properties,
    });
    return file('East/' + path, xml);
  }
  const original = globalThis.DOMParser;
  t.after(() => {
    if (original === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = original;
  });
  globalThis.DOMParser = class {
    parseFromString(xml) { return exports.get(xml); }
  };
  return { tree, scopedRun };
}

test('XML IDs with leading punctuation retain discovery conflicts through queue restore', async t => {
  const { tree } = repositoryTree(t);
  for (const id of ['-secondary', '.secondary']) {
    const xml = tree('mapped.xml', [['Panel', 'shell'], ['Mapped Caption', id]]);
    const files = [script(['RepositoriesCollection.Add "mapped.xml"', check,
      check.replace('Local Caption', 'Mapped Caption')].join('\n')), xml];
    const report = (...controls) => inventory([button('applyChanges'), ...controls], ['shell']);
    const review = site => {
      assert.deepEqual(site.candidates, ['applyChanges']);
      return approve(site);
    };
    const valid = report(button(id));
    const { cases } = await importFolder(files, data, {}, '', review, valid);
    const restored = await restoreCases(cases);
    assert.equal(restored.length, 2);
    assert.equal((await verifiedControls(restored, valid)).size, 2);
    assert.deepEqual(restored.map(row => row.script), ['Active', 'Idle'].map(value =>
      'exact-button-text @scope:shell/applyChanges = ' + value + ' | exact-button-text @scope:shell/' + id + ' = ' + value));
    for (const changed of [
      report({ ...button(id), controlType: 'Edit' }),
      report(button(id), { ...button(id), enabled: false }),
      report({ ...button(id), treeUnique: false }),
    ]) {
      const blocked = await importFolder(files, data, {}, '', review, changed);
      assert.equal(blocked.cases.length, 2);
      assert.ok(blocked.cases.every(row => !row.script && /Conflicting control type/.test(row.migrationGap)));
      assert.equal((await verifiedControls(restored, changed)).size, 0);
    }
  }
});

test('reviewed selectors retain every window mapping after later repository loads', async (t) => {
  const { tree, scopedRun } = repositoryTree(t);
  for (const windowSensitive of [false, true]) {
    const label = windowSensitive ? 'Recovery Code' : 'Panel';
    const name = windowSensitive ? 'Caption' : 'Verification Code';
    const xml = tree('labels.xml', [[label, 'shell'], [name, 'plainField']]);
    const operation = check.replace('Panel', label).replace('Local Caption', name);
    const { cases } = await scopedRun([
      script(['RepositoriesCollection.Add "labels.xml"', check.replace('Panel', 'automationid:=shell'), operation].join('\n')), xml,
    ]);
    for (const item of await restoreCases(cases)) {
      assert.match(item.sourceMap, /:2 Reviewed control Button/);
      assert.match(item.migrationGap, /:3 — Sensitive control/);
      assert.equal(item.script, '');
    }
    assert.doesNotMatch(saveQueue(cases), /plainField|Verification Code|Recovery Code/);
  }
  const mapped = tree('mapped.xml', [['Panel', 'shell'], ['Mapped Caption', 'restrictedField']]);
  const mixed = ['RepositoriesCollection.Add "mapped.xml"', check, check.replace('Local Caption', 'Mapped Caption')];
  const report = inventory([button('applyChanges'), { ...button('restrictedField'), sensitive: true }], ['shell']);
  const blocked = await importFolder([script(mixed.join('\n')), mapped], data, {}, '', site => approve(site), report);
  for (const item of await restoreCases(blocked.cases)) {
    assert.match(item.sourceMap, /:2 Reviewed control Button/);
    assert.match(item.migrationGap, /:3 — Sensitive control/);
    assert.equal(item.script, '');
  }
  assert.doesNotMatch(saveQueue(blocked.cases), /restrictedField|Mapped Caption/);
  for (const ext of ['bdb', 'tsr']) {
    const path = 'paired.' + ext;
    const entries = [['Panel', 'shell'], ['Local Caption', 'applyChanges']];
    const inline = tree(path, entries);
    for (const id of ['applyChanges', 'another']) {
      const sidecar = tree(path + '.xml', [entries[0], ['Local Caption', id]]);
      const { cases } = await run([
        script('RepositoriesCollection.Add "' + path + '"\n' + check), inline, sidecar,
      ], () => assert.fail('Repository evidence cannot be overridden'));
      if (id === 'applyChanges') {
        assert.deepEqual(cases.map(item => item.script), ['Active', 'Idle'].map(value =>
          'exact-button-text @scope:shell/applyChanges = ' + value));
      } else {
        assert.ok(cases.every(item => !item.script && /Unsupported repository/.test(item.migrationGap)));
      }
    }
  }
  for (const parent of ['Panel', 'Sibling']) {
    const xml = tree('scope.xml', [['Panel', 'shell'], ['Details', 'pane'], ['Alternate', 'applyChanges']],
      [-1, -1, parent === 'Panel' ? 0 : 1]);
    const load = 'RepositoriesCollection.Add "scope.xml"';
    const literal = check.replace('Panel', 'automationid:=shell');
    for (const lines of [[load, check], [literal, load], [literal, 'RunAction "Load"']]) {
      const files = [script(lines.join('\n')), xml];
      if (lines[1].startsWith('RunAction')) files.push(file('East/Load/Script.mts', load));
      const { cases } = await scopedRun(files);
      const restored = await restoreCases(cases);
      assert.equal(restored.length, 2);
      for (const [index, item] of restored.entries()) {
        const expected = 'exact-button-text @scope:shell/applyChanges = ' + ['Active', 'Idle'][index];
        if (lines[0] === literal) {
          assert.equal(item.expected, expected);
          assert.match(item.sourceMap, /:1 Reviewed control Button/);
          if (parent === 'Panel') assert.match(item.migrationGap, /conflicts with repository/);
        }
        if (parent === 'Panel') assert.equal(item.script, '');
        else assert.equal(item.script, expected, item.migrationGap);
      }
    }
  }
  const initial = tree('base.xml', [['Panel', 'shell'], ['Details', 'pane']]);
  const load = 'RepositoriesCollection.Add "later.xml"';
  const flat = tree('flat.xml', [['Panel', 'shell']]);
  const flatLoad = 'RepositoriesCollection.Add "flat.xml"';
  for (const otherId of ['shell', 'elsewhere']) {
    const other = tree('later.xml', [['Other', otherId]]);
    for (const lines of [[flatLoad, load, check], [load, flatLoad, check], [flatLoad, check, load]]) {
      const { cases } = await scopedRun([script(lines.join('\n')), flat, other]);
      const restored = await restoreCases(cases);
      assert.equal(restored.length, 2);
      for (const [index, item] of restored.entries()) {
        assert.equal(item.expected, 'exact-button-text @scope:shell/applyChanges = ' + ['Active', 'Idle'][index]);
        if (otherId === 'shell') {
          assert.equal(item.script, '');
          assert.match(item.migrationGap, /conflicts with repository/);
        } else assert.equal(item.script, item.expected, item.migrationGap);
      }
    }
  }
  // Discovery identifies the pinned window even when the script has no root ID.
  for (const rootId of ['shell', 'elsewhere']) {
    for (const entries of [[['Other', rootId]], [['Other', rootId], ['Child', 'pane']],
      [['Other', rootId], ['Child', 'shell']]]) {
      const xml = tree('later.xml', entries);
      for (const lines of [[load, check], [check, load], [check, 'RunAction "Load"']]) {
        const files = [script(lines.join('\n')), xml];
        if (lines[1].startsWith('RunAction')) files.push(file('East/Load/Script.mts', load));
        const { cases } = await scopedRun(files);
        assert.equal(cases.length, 2);
        const restored = await restoreCases(cases);
        assert.equal(restored.length, cases.length);
        for (const [index, item] of restored.entries()) {
          assert.equal(item.expected, 'exact-button-text @id:applyChanges = ' + ['Active', 'Idle'][index]);
          if (rootId === 'shell') {
            assert.equal(item.script, '');
            assert.match(item.migrationGap, /conflicts with repository/);
          } else assert.equal(item.script, item.expected, item.migrationGap);
        }
      }
    }
  }
  const nested = check.replace('.SwfButton', '.SwfWindow("Details").SwfButton');
  for (const [operation, entries, throughCall, valid] of [
    [check, [['Panel', 'other']], false, false],
    [check, [['Panel', 'shell']], true, false],
    [nested, [['Panel', 'other']], true, false],
    [nested, [['Details', 'other']], false, false],
    [nested, [['Different', 'shell'], ['Child', 'pane']], true, false],
    [nested.replace('Panel', 'automationid:=shell'), [['Panel', 'other']], false, false],
    [nested, [['Unrelated', 'other']], true, true],
    // A different root cannot collide with the reviewed selector.
    [check, [['Other', 'elsewhere'], ['Alternate', 'applyChanges']], true, true],
    [nested, [['Other', 'elsewhere'], ['Alternate', 'applyChanges']], false, true],
    [check, [['Other', 'shell'], ['Alternate', 'applyChanges']], true, false],
  ]) {
    const body = ['RepositoriesCollection.Add "base.xml"', operation, throughCall ? 'RunAction "Load"' : load];
    const files = [script(body.join('\n')), initial, tree('later.xml', entries)];
    if (throughCall) files.push(file('East/Load/Script.mts', load));
    const { cases } = await scopedRun(files, operation.includes('Details'));
    for (const item of await restoreCases(cases)) {
      assert.match(item.expected, /^exact-button-text @scope:shell\/(pane\/)?applyChanges = /);
      if (valid) assert.equal(item.script, item.expected);
      else {
        assert.equal(item.script, '');
        assert.match(item.migrationGap, /conflicts with repository/);
      }
    }
  }
});

test('a declared type and confirmation cannot replace unique approved Windows evidence', async () => {
  const choice = button('applyChanges');
  const other = button('alternative');
  const valid = inventory([choice]);
  const screen = valid.scan.screens[0];
  const screens = (...screens) => ({ ...valid, scan: { ...valid.scan, screens } });
  for (const report of [
    undefined, { ...valid, inventories: [] }, { ...valid, kind: 'web' },
    screens({ ...screen, provider: 'legacy' }), screens({ ...screen, truncated: true }),
    screens({ ...screen, partial: true }), screens(screen, screen),
    inventory([other]), inventory([other, choice, { ...choice, enabled: false }]),
    ...[{ controlType: 'Edit' }, { enabled: false }, { sensitive: true }, { isPassword: true },
      { name: 'Recovery Code' }].map(change => inventory([other, { ...choice, ...change }])),
  ]) {
    const { cases } = await importFolder([script()], data, {}, '', site => {
      assert.deepEqual(site.candidates, ['alternative']);
      return approve(site);
    }, report);
    assert.ok(cases.every(item => !item.script && !item.uftProof && item.migrationGap));
    assert.doesNotMatch(saveQueue(cases), /applyChanges|Recovery Code|Local Caption/);
  }
});

test('review choices and signed checkpoints stay bound to their campaign target', async () => {
  const report = inventory([button('applyChanges'), button('passwordBox')]);
  const { cases } = await importFolder([script()], data, {}, '', site => {
    assert.deepEqual(site.candidates, ['applyChanges']);
    assert.ok(Object.isFrozen(site.candidates));
    assert.equal(site.target, 'desktop');
    return approve(site);
  }, report);
  const reopened = await restoreCases(cases);
  for (const target of ['other', undefined, 'desktop']) {
    classify(reopened, { kind: 'windows', target }, await verifiedControls(reopened, report));
    assert.ok(reopened.every(item => item.status === (target === 'desktop' ? 'Ready' : 'Review')));
  }
  assert.doesNotMatch(saveQueue(cases), /passwordBox|Local Caption/);
  await assert.rejects(restoreCases(cases.map(item => ({ ...item, uftTarget: 'other' }))), /source map/);
});

test('normalized Windows discovery only offers verified non-sensitive edits', async () => {
  const map = sessionMap('windows');
  const controls = ['fieldOne', 'fieldTwo', 'fieldThree', 'fieldFour', 'fieldFive'].map(automationId => ({
    automationId, controlType: 'Edit', role: 'textbox', enabled: true, sensitive: false, treeUnique: true, name: 'Entry',
  }));
  map.observe({ backend: 'uia3', controls });
  const flagged = structuredClone(controls);
  flagged[0].name = 'Recovery Code';
  flagged[1].sensitive = true;
  flagged[2].isPassword = true;
  map.observe({ backend: 'uia3', controls: flagged });
  const fresh = sessionMap('windows');
  fresh.observe({ backend: 'uia3', controls });
  delete fresh.result.screens[0].controls[3].sensitive;
  for (const inventories of [[map.result, fresh.result], [fresh.result, map.result]]) {
    const scan = combineMaps(structuredClone(inventories));
    assert.doesNotMatch(JSON.stringify(scan), /Recovery Code|Entry/);
    const edit = 'SwfWindow("Panel").SwfEdit("Entry").Set DataTable("Status")';
    const body = edit + '\n' + check.replace('Local Caption', 'automationid:=endState');
    for (const { automationId } of controls) {
      let calls = 0;
      const { cases } = await importFolder([script(body)], data, {}, '', site => {
        calls++;
        assert.deepEqual(site.candidates, ['fieldFive']);
        return { site, automationId, controlType: 'Edit', confirmed: true };
      }, { ...inventory([]), scan });
      assert.equal(calls, 1);
      for (const item of cases) {
        if (automationId === 'fieldFive') assert.match(item.script, /^fill @id:fieldFive = /);
        else assert.ok(item.migrationGap && !item.script && !item.uftProof);
      }
      assert.doesNotMatch(saveQueue(cases), /Recovery Code|fieldOne|fieldTwo|fieldThree|fieldFour/);
    }
  }
});

test('scoped review requires the exact discovered window path for each candidate', async () => {
  const root = check.replace('Panel', 'automationid:=shell');
  const nested = root.replace('.SwfButton', '.SwfWindow("automationid:=pane").SwfButton');
  for (const [body, path] of [[root, ['shell']], [nested, ['shell', 'pane']]]) {
    for (const wrong of [undefined, ['Shell'], ['other', 'pane'], ['shell', 'other'], path.slice(0, -1), [...path, 'extra']]) {
      const report = inventory([button('alternate')], path);
      report.scan.screens.push(inventory([button('applyChanges')], wrong).scan.screens[0]);
      const { cases } = await importFolder([script(body)], data, {}, '', site => {
        assert.deepEqual(site.candidates, ['alternate']);
        assert.deepEqual(site.windowPath, path);
        return approve(site);
      }, report);
      assert.ok(cases.every(item => !item.script && item.migrationGap && !item.uftProof));
      assert.doesNotMatch(saveQueue(cases), /applyChanges/);
    }
  }
});

test('pinned discovery supplies root evidence only for the observed window', async () => {
  for (const id of ['shell', 'other', 'passwordField', undefined]) {
    const map = sessionMap('windows');
    map.observe({ backend: 'uia3', windowPath: id && [id], controls: [{ ...button('applyChanges'), role: 'button' }] });
    const scan = combineMaps([map.result]);
    assert.doesNotMatch(JSON.stringify(scan), /passwordField/);
    const { cases } = await importFolder([script(check.replace('Panel', 'automationid:=shell'))], data, {}, '', site => {
      assert.equal(id, 'shell');
      return approve(site);
    }, { ...inventory([]), scan });
    for (const item of cases) {
      if (id === 'shell') assert.match(item.script, /^exact-button-text @scope:shell\/applyChanges = /);
      else assert.ok(!item.script && item.migrationGap);
    }
  }
});

function observeRoots(...roots) {
  const map = sessionMap('windows');
  for (const root of roots) map.observe({
    backend: 'uia3', controls: [{ ...button('applyChanges'), role: 'button' }], ...root,
  });
  return JSON.parse(JSON.stringify(map.result));
}
const rootReport = (...sessions) => ({ ...inventory([]), scan: combineMaps(sessions) });

test('a redacted root vetoes unscoped review across repeated and stored discovery', async () => {
  const source = script(check.split('.CheckProperty')[0] + '.Click');
  const clean = rootReport(observeRoots({}));
  const { cases } = await importFolder([source], undefined, {}, '', site => approve(site), clean);
  assert.equal(cases.length, 1);
  assert.match(cases[0].sourceMap, /Reviewed control Button\n.*click @id:applyChanges/);
  assert.match(cases[0].migrationGap, /Missing final exact checkpoint/);
  for (const root of [{ windowPath: ['passwordField'] }, { windowPath: ['Recovery Code'] },
    { windowPath: ['One\u00a0Time Code'] }, { windowPath: ['One\u2011time code'] }, { windowPath: ['One\u058atime code'] }, { sensitiveRoot: true }]) {
    for (const roots of [[root], [root, {}], [{}, root]]) {
      for (const blocked of [rootReport(observeRoots(...roots)), rootReport(...roots.map(r => observeRoots(r)))]) {
        assert.equal(blocked.scan.screens[0].sensitiveRoot, true);
        assert.doesNotMatch(JSON.stringify(blocked), /passwordField|Recovery|One\s*Time/);
        const result = await importFolder([source], undefined, {}, '', () => assert.fail('Unexpected review'), blocked);
        assert.ok(result.cases.length && result.cases.every(item => item.migrationGap && !item.script));
        assert.doesNotMatch(saveQueue(result.cases), /applyChanges|passwordField|Recovery|One\s*Time/);
      }
    }
  }
});

test('a sensitive root revokes restored approvals even when the screen digest is unchanged', async () => {
  const clean = rootReport(observeRoots({}));
  const ready = await importFolder([script()], data, {}, '', site => approve(site), clean);
  const restored = await restoreCases(ready.cases);
  assert.equal(restored.length, 2);
  assert.equal((await verifiedControls(restored, clean)).size, 2);
  for (const root of [{ windowPath: ['Recovery Code'] }, { windowPath: ['One\u2011time code'] }, { windowPath: ['One\u2e40time code'] }, { sensitiveRoot: true }]) {
    const blocked = rootReport(observeRoots(root));
    assert.equal(blocked.scan.screens[0].digest, clean.scan.screens[0].digest);
    classify(restored, blocked, await verifiedControls(restored, blocked));
    assert.ok(restored.every(item => item.status === 'Review'));
    assert.deepEqual(planManifest('', restored).plans, []);
  }
});

test('review blocks undiscovered sensitive IDs in unscoped operations and redacts the queue', async () => {
  for (const operation of [
    'SwfButton("automationid:=otpEntry").Click',
    'SwfEdit("automationid:=credentialField").Set DataTable("Status")',
    'SwfButton("automationid:=verification_code").CheckProperty "name", DataTable("Status")',
    'SwfButton("automationid:=one\u2011timeCode").Click',
  ]) {
    const explicit = 'SwfWindow("Panel").' + operation;
    for (const [body, line] of [[[explicit, check], 1], [[check, explicit, check], 2]]) {
      const { cases } = await run([script(body.join('\n'))], site => approve(site));
      for (const item of await restoreCases(cases)) {
        assert.equal(item.script, '');
        assert.ok(item.migrationGap.includes('Script.mts:' + line + ' — Sensitive control'));
        assert.equal(item.uftRequirements, undefined);
      }
    assert.doesNotMatch(saveQueue(cases), /otpEntry|credentialField|verification_code|one.timeCode/i);
    }
  }
});

test('restore rejects a previously signed review containing a sensitive explicit click', async () => {
  const click = 'SwfWindow("Panel").SwfButton("automationid:=openMenu").Click';
  const { cases } = await runSingle([script(click + '\n' + check)], site => approve(site));
  assert.match(cases[0].script, /^click @id:openMenu /);
  const previous = JSON.parse(JSON.stringify(cases[0]).replaceAll('openMenu', 'otpEntry'));
  previous.uftProof = await sealReview(previous);
  await assert.rejects(restoreCases([previous]), /source map/);
});

test('review mode blocks sensitive explicit selectors before and after a logical binding', async () => {
  const explicit = check.replace('Local Caption', 'automationid:=restrictedField');
  const fill = 'SwfWindow("Panel").SwfEdit("automationid:=restrictedField").Set DataTable("Status")';
  for (const flags of [{ sensitive: true }, { isPassword: true }, { name: 'Recovery Code' }]) {
    for (const [body, line] of [[[fill, check], 1], [[check, explicit], 2]]) {
      const report = inventory([button('applyChanges'), button('restrictedField')]);
      // A second observation must retain the veto even when the ID is
      // ambiguous or disabled and would never appear in the picker.
      report.scan.screens.push(inventory([{ ...button('restrictedField'), enabled: false, ...flags }]).scan.screens[0]);
      const { cases } = await importFolder([script(body.join('\n'))], data, {}, '', site => approve(site), report);
      for (const item of await restoreCases(cases)) {
        assert.equal(item.script, '');
        assert.ok(item.migrationGap.includes('Script.mts:' + line + ' — Sensitive control'));
        assert.equal(item.uftRequirements, undefined);
      }
      assert.doesNotMatch(saveQueue(cases), /restrictedField|Recovery Code/);
    }
  }
});

test('review mode checks scoped selectors in called actions against discovery', async () => {
  const scoped = check.replace('Panel', 'automationid:=shell');
  const files = [script(scoped + '\nRunAction "Inspect"'),
    file('East/Inspect/Script.mts', scoped.replace('Local Caption', 'automationid:=restrictedField'))];
  for (const id of ['restrictedField', 'shell']) {
    const report = inventory([button('applyChanges'), { ...button(id), sensitive: true }], ['shell']);
    const { cases } = await importFolder(files, data, {}, '', site => approve(site), report);
    for (const item of await restoreCases(cases)) {
      assert.equal(item.script, '');
      assert.match(item.migrationGap, /Sensitive control/);
    }
    assert.ok(!saveQueue(cases).includes(id));
  }
});

test('one pinned workflow cannot combine unscoped reviews across discovered windows', async () => {
  const body = check + '\n' + check.replace('Local Caption', 'Other Caption');
  for (const secondPath of [['secondary'], ['primary', 'child'], undefined, ['primary']]) {
    const report = inventory([button('first')], ['primary']);
    report.scan.screens.push(inventory([button('second')], secondPath).scan.screens[0]);
    let prompts = 0;
    const { cases } = await importFolder([script(body)], data, {}, '', site =>
      approve(site, ++prompts === 1 ? 'first' : 'second'), report);
    if (secondPath?.length === 1 && secondPath[0] === 'primary') {
      assert.equal(prompts, 2);
      for (const item of cases) {
        assert.match(item.script, /^exact-button-text @id:first = (Active|Idle) \| exact-button-text @id:second = \1$/);
        assert.ok(item.uftProof);
      }
    } else {
      assert.equal(prompts, 0);
      assert.ok(cases.every(item => !item.script && item.migrationGap && !item.uftProof));
    }
  }
});

test('review detects same-size opaque repository changes beyond the classification prefix', async () => {
  for (const extension of ['bdb', 'tsr']) {
    const name = 'layout.' + extension;
    const bytes = new Uint8Array(4096);
    const asset = file('East/' + name, bytes);
    asset.slice = (...args) => new Blob([bytes]).slice(...args);
    const source = script('RepositoriesCollection.Add "' + name + '"\n' + check);
    await assert.rejects(run([source, asset], site => {
      bytes[bytes.length - 1] = 1;
      return approve(site);
    }), /Source evidence changed/);
  }
});

test('a sensitive button label vetoes review in either observation order, including stored scans', async () => {
  const snapshot = name => ({
    backend: 'uia3',
    controls: [
      { ...button('restrictedAction'), role: 'button', name, selector: '@id:restrictedAction' },
      { ...button('alternate'), role: 'button', name: 'Other', selector: '@id:alternate' },
    ],
  });
  function observe(names) {
    const map = sessionMap('windows');
    for (const name of names) map.observe(snapshot(name));
    return JSON.parse(JSON.stringify(map.result));
  }
  const click = script(check.split('.CheckProperty')[0] + '.Click');
  for (const label of ['OTPEntry', 'otpentry', 'InputOTPValue', 'Access.Key', 'otpentry|hidden']) {
    for (const names of [[label, 'Continue'], ['Continue', label]]) {
      const stored = names.map(name => {
        const scan = observe(['Continue']);
        // Older inventories persisted the label with an explicit false flag.
        scan.screens[0].controls[0].name = name;
        return scan;
      });
      for (const scan of [observe(names), combineMaps(names.map(name => observe([name]))), combineMaps(stored)]) {
        assert.equal(scan.screens.length, 1);
        assert.equal(scan.screens[0].controls[0].sensitive, true);
        assert.ok(!JSON.stringify(scan).includes(label));
        assert.doesNotMatch(JSON.stringify(scan), /restrictedAction/);
        let offered = false;
        const { cases } = await importFolder([click], undefined, {}, '', site => {
          offered = true;
          assert.deepEqual(site.candidates, ['alternate']);
          return approve(site, 'restrictedAction');
        }, { ...inventory([]), scan });
        assert.ok(offered && cases.length && cases.every(item => item.migrationGap && !item.script));
      }
    }
  }
});

test('agent evidence survives runner, persisted discovery, control review and queue restore', async () => {
  const { windowsSnapshot } = await import('../runner/engine.mjs');
  const wire = value => JSON.parse(JSON.stringify(value));
  assert.equal(wire(windowsSnapshot({ sensitiveRoot: true })).sensitiveRoot, true);
  const control = (id, flags = {}) => ({
    ...button(id), name: 'Action', role: 'button', selector: '@id:' + id, ...flags,
  });
  function discover(controls, partial = false) {
    const map = sessionMap('windows');
    const snapshot = windowsSnapshot(wire({
      backend: 'uia3', controls, partial, truncated: false,
      coverageReasons: partial ? ['opaqueRegion'] : [],
    }));
    map.observe(wire(snapshot));
    return wire(map.result);
  }
  for (const treeUnique of [false, undefined, null, 'true']) {
    const ambiguous = discover([control('applyChanges', { treeUnique }), control('alternate')]);
    const verified = discover([control('applyChanges'), control('alternate')]);
    for (const observations of [[ambiguous], [ambiguous, verified], [verified, ambiguous]]) {
      const report = { ...inventory([]), scan: wire(combineMaps(wire(observations))) };
      let offered = false;
      const { cases } = await importFolder([script()], data, {}, '', site => {
        offered = true;
        assert.deepEqual(site.candidates, ['alternate']);
        return approve(site, 'applyChanges');
      }, report);
      assert.ok(offered && cases.length && cases.every(item => item.migrationGap && !item.script && !item.uftProof));
    }
  }
  for (const missing of [undefined, null]) {
    const scan = discover([control('unknownAction', { sensitive: missing })]);
    const verified = discover([control('unknownAction')]);
    for (const observations of [[scan], [scan, verified], [verified, scan],
      [discover([control('unknownAction')], true)]]) {
      const report = { ...inventory([]), scan: wire(combineMaps(wire(observations))) };
      const { cases } = await importFolder([script()], data, {}, '', () => assert.fail('Unverified choice'), report);
      assert.ok(cases.length && cases.every(item => item.migrationGap && !item.script));
    }
  }
  for (const flags of [{ sensitive: true }, { isPassword: true }, { name: 'Verification Code' }]) {
    const observed = discover([control('applyChanges'), control('privateAction', flags), control('privateAction')]);
    const report = { ...inventory([]), scan: wire(combineMaps([observed])) };
    assert.doesNotMatch(JSON.stringify([observed, report]), /privateAction|Verification Code/);
    const review = site => {
      assert.deepEqual(site.candidates, ['applyChanges']);
      return approve(site);
    };
    const { cases } = await importFolder([script()], data, {}, '', review, report);
    assert.deepEqual((await restoreCases(cases)).map(item => item.script),
      ['Active', 'Idle'].map(value => 'exact-button-text @id:applyChanges = ' + value));
    const explicit = check.replace('Local Caption', 'automationid:=privateAction');
    const blocked = await importFolder([script(check + '\n' + explicit)], data, {}, '', review, report);
    assert.ok(blocked.cases.length && blocked.cases.every(item => !item.script && /Sensitive control/.test(item.migrationGap)));
    assert.doesNotMatch(saveQueue(blocked.cases), /privateAction/);
  }
});

test('current evidence must cover every reviewed location and exclude newly sensitive explicit selectors', async () => {
  const app = { kind: 'windows', target: 'desktop' };
  const item = {
    uftImportId: 'a'.repeat(32), uftTarget: app.target,
    script: 'click @scope:Root/first | click @scope:Root/second | exact-name @id:status = Done',
    uftRequirements: JSON.stringify([
      ['Sample/Action0/Script.mts:1', 'Button', 'click', '@scope:Root/first', null],
      ['Sample/Action0/Script.mts:2', 'Button', 'click', '@scope:Root/second', null],
      ['Sample/Action0/Script.mts:3', null, 'name', '@id:status = Done', null],
    ]),
  };
  const cases = [item];
  const controls = [button('first'), button('second')];
  classify(cases, app);
  assert.equal(item.status, 'Review');
  for (const changed of [
    inventory(controls.slice(1), ['Root']),
    inventory(controls, ['Other']),
    inventory([...controls, { ...button('status'), sensitive: true }], ['Root']),
    inventory([...controls, { ...button('Root'), sensitive: true }], ['Root']),
  ]) {
    classify(cases, app, await verifiedControls(cases, changed));
    assert.equal(item.status, 'Review');
    assert.deepEqual(planManifest('', cases).plans, []);
  }
  classify(cases, app, await verifiedControls(cases, inventory(controls, ['Root'])));
  assert.equal(item.status, 'Ready');
});

test('unqualified approvals stay bound to the original root and screen after queue restore', async () => {
  for (const path of [undefined, ['Main']]) {
    const report = inventory([button('applyChanges')], path);
    const { cases } = await importFolder([script()], data, {}, '', site => {
      assert.deepEqual(site.windowPath, path ?? []);
      return approve(site);
    }, report);
    const restored = await restoreCases(cases);
    assert.equal(restored.length, 2);
    for (const rows of [cases, restored]) {
      assert.equal((await verifiedControls(rows, report)).size, 2);
      for (const replacement of [
        { sensitiveRoot: true },
        { windowPath: ['Other'] }, { windowPath: path ? undefined : ['Main'] },
        { digest: 'b'.repeat(64) }, { digest: undefined },
      ]) {
        const changed = structuredClone(report);
        Object.assign(changed.scan.screens[0], replacement);
        classify(rows, report, await verifiedControls(rows, changed));
        assert.ok(rows.every(row => row.status === 'Review'));
        assert.deepEqual(planManifest('', rows).plans, []);
      }
    }
    await assert.rejects(restoreCases(cases.map(row => ({ ...row, uftWindow: '[]' }))), /source map/);
  }
});

test('credential labels veto reviewed fills at import and after queue reopening', async () => {
  const body = 'SwfWindow("Panel").SwfEdit("Entry").Set DataTable("Status")\n' +
    check.replace('Local Caption', 'automationid:=endState');
  const report = name => inventory([{ ...button('neutralField'), controlType: 'Edit', isPassword: false, name }]);
  const review = site => ({ site, automationId: 'neutralField', controlType: 'Edit', confirmed: true });
  const safe = report('Shipping address');
  const { cases } = await importFolder([script(body)], data, {}, '', review, safe);
  const restored = await restoreCases(cases);
  assert.equal(restored.length, 2);
  assert.equal((await verifiedControls(restored, safe)).size, 2);
  for (const name of ['Card PIN', 'CVV', 'Payment CVV2', 'securityPin', 'CVC', 'One\u2011time code', 'One\u058atime code', 'One\u2e40time code']) {
    const changed = report(name);
    for (const [source, discovery] of [[body, changed], [body.replace('Entry', name), safe]]) {
      const blocked = await importFolder([script(source)], data, {}, '', () => assert.fail('Credential offered'), discovery);
      assert.ok(blocked.cases.length && blocked.cases.every(row => row.migrationGap && !row.script && !row.uftProof));
      assert.equal(saveQueue(blocked.cases).includes(name), false);
    }
    classify(restored, changed, await verifiedControls(restored, changed));
    assert.ok(restored.every(row => row.status === 'Review'));
    assert.deepEqual(planManifest('', restored).plans, []);
    assert.equal(saveQueue(restored).includes(name), false);
  }
});

test('ordinary identifiers remain usable for reviewed checkpoints', async () => {
  for (const id of ['Ping', 'Pinboard', 'pingStatus', 'SpinBox', 'pinwheel']) {
    const report = inventory([{ ...button(id), name: id }]);
    const { cases } = await importFolder([script(check.replace('Local Caption', id))], data, {}, '',
      site => approve(site, id), report);
    const restored = await restoreCases(cases);
    assert.equal((await verifiedControls(restored, report)).size, 2);
    assert.deepEqual(restored.map(row => row.script), ['Active', 'Idle'].map(value =>
      'exact-button-text @id:' + id + ' = ' + value));
  }
});

test('review offers ordinary IDs without letting confirmation replace missing checkpoint data', async () => {
  const report = inventory(['Ping', 'Pinboard', 'txtPINEntry', 'securityPin'].map(button));
  const offers = [];
  const { cases } = await importFolder([script(check)], undefined, {}, '', site => {
    offers.push([...site.candidates].sort());
    return approve(site, 'Ping');
  }, report);
  assert.deepEqual(offers, [['Pinboard', 'Ping']]);
  assert.equal(cases.length, 1);
  assert.ok(cases[0].migrationGap && !cases[0].script && !cases[0].uftProof);
  assert.doesNotMatch(saveQueue(cases), /txtPINEntry|securityPin/);
});

test('explicit source classes and checkpoint types survive review and discovery refresh', async () => {
  const explicit = check.replace('Local Caption', 'automationid:=secondary');
  for (const line of [
    explicit, explicit.replace(/CheckProperty.*/, 'Click'),
    explicit.replace('"text"', '"name"'),
    explicit.replace('SwfButton', 'SwfEdit').replace(/CheckProperty.*/, 'Set DataTable("Status")'),
  ]) {
    const edit = line.includes('SwfEdit');
    const control = controlType => ({ ...button('secondary'), controlType });
    const report = inventory([button('applyChanges'), control(edit ? 'Edit' : 'Button')]);
    const changed = inventory([button('applyChanges'), control(edit ? 'Button' : 'Edit')]);
    const files = [script(line + '\n' + check)];
    const { cases } = await importFolder(files, data, {}, '', site => approve(site), report);
    const restored = await restoreCases(cases);
    for (const rows of [cases, restored]) {
      assert.equal((await verifiedControls(rows, report)).size, 2);
      classify(rows, report, await verifiedControls(rows, changed));
      assert.ok(rows.every(row => row.status === 'Review'));
      assert.deepEqual(planManifest('', rows).plans, []);
    }
    const blocked = await importFolder(files, data, {}, '', site => approve(site), changed);
    assert.ok(blocked.cases.every(row => !row.script && /Conflicting control type/.test(row.migrationGap)));
  }
});

test('unqualified discovery rejects direct and redacted root vetoes before review and after restore', async () => {
  const safe = inventory([button('applyChanges')], ['Main']);
  const { cases } = await importFolder([script()], data, {}, '', site => approve(site), safe);
  const restored = await restoreCases(cases);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify('Main')));
  for (const veto of [{ ...button('Main'), sensitive: true }, { blockedId: Buffer.from(hash).toString('hex') }]) {
    const changed = inventory([button('applyChanges'), veto], ['Main']);
    let offered = false;
    const blocked = await importFolder([script()], data, {}, '', site => {
      offered = true;
      return approve(site);
    }, changed);
    assert.equal(offered, false);
    assert.ok(blocked.cases.every(row => row.migrationGap && !row.script));
    for (const rows of [cases, restored]) {
      classify(rows, safe, await verifiedControls(rows, changed));
      assert.ok(rows.every(row => row.status === 'Review'));
      assert.deepEqual(planManifest('', rows).plans, []);
    }
  }
});

test('live verification checks legacy explicit operations and pinned roots independently', async () => {
  const report = (...extra) => inventory([button('primary'), ...extra], ['Main']);
  const item = {
    uftImportId: 'a'.repeat(32), uftTarget: 'desktop',
    uftWindow: JSON.stringify([['Main', 'a'.repeat(64)]]),
  };
  for (const [requirement, type, incompatible] of [
    ['text', null, 'Edit'], ['fill', null, 'Button'], ['selection', null, 'Button'],
    ['click', 'Button', 'Edit'], ['name', 'Edit', 'Button'],
  ]) {
    const explicit = ['Sample/Action0/Script.mts:1', null, requirement,
      '@id:secondary' + (requirement === 'click' ? '' : ' = Active'), null];
    if (type) explicit.push(type);
    item.uftRequirements = JSON.stringify([explicit,
      ['Sample/Action0/Script.mts:2', 'Button', 'text', '@id:primary = Active', null]]);
    assert.ok((await verifiedControls([item], report())).has(item));
    for (const veto of [
      { ...button('secondary'), controlType: incompatible },
      { ...button('Main'), sensitive: true },
    ]) assert.equal((await verifiedControls([item], report(veto))).size, 0);
  }
});

test('explicit targets require unique matching window evidence when observed', async () => {
  const explicit = check.replace('Panel', 'automationid:=Main').replace('Local Caption', 'automationid:=secondary');
  const logical = check.replace('Panel', 'automationid:=Main');
  const files = [script(explicit + '\n' + logical)];
  const review = site => approve(site);
  const report = inventory([button('applyChanges'), button('secondary')], ['Main']);
  const { cases } = await importFolder(files, data, {}, '', review, report);
  const restored = await restoreCases(cases);
  assert.equal(restored.length, 2);
  const absent = inventory([button('applyChanges')], ['Main']);
  for (const valid of [report, absent])
    assert.equal((await verifiedControls(restored, valid)).size, 2);
  for (const [path, unique] of [[['Main'], false], [['Other'], true], [undefined, true],
    [['Main', 'Child'], true]]) {
    const changed = structuredClone(absent);
    changed.scan.screens.push(inventory([{ ...button('secondary'), treeUnique: unique }], path).scan.screens[0]);
    const blocked = await importFolder(files, data, {}, '', review, changed);
    assert.equal(blocked.cases.length, 2);
    assert.ok(blocked.cases.every(row => /Conflicting control/.test(row.migrationGap) && !row.script && !row.uftRequirements));
    classify(restored, changed, await verifiedControls(restored, changed));
    assert.ok(restored.every(row => row.status === 'Review'));
    assert.deepEqual(planManifest('', restored).plans, []);
  }
});

test('a hidden duplicate vetoes an unqualified explicit click alongside a reviewed click', async () => {
  const click = check.split('.CheckProperty')[0] + '.Click';
  const files = [script(click + '\n' + click.replace('Local Caption', 'automationid:=secondary'))];
  for (const treeUnique of [true, false, undefined]) {
    const report = inventory([button('applyChanges'), { ...button('secondary'), treeUnique }]);
    const { cases: [row] } = await importFolder(files, undefined, {}, '', site => approve(site), report);
    assert.match(row.sourceMap, /Reviewed control Button/);
    assert.match(row.migrationGap, /Missing final exact checkpoint/);
    assert.equal(/Conflicting control/.test(row.migrationGap), !treeUnique);
    assert.equal(row.script, '');
  }
});

test('implicit action repositories veto conflicting reviews only in visited actions of their project', async t => {
  const { tree } = repositoryTree(t);
  for (const suffix of ['.bdb', '.bdb.xml']) {
    for (const entries of [[['Local Caption', 'alternate']], [['Other', 'applyChanges']]]) {
      const path = 'Inspect/Local' + suffix;
      const files = [
        script('RunAction "Inspect"'), file('East/Inspect/Script.mts', check), tree(path, entries),
        script(check, 'West'), file('West/Action0/Local.bdb', new Uint8Array([0, 1])),
      ];
      if (suffix.endsWith('.xml')) files.push(file('East/Inspect/Local.bdb', 'opaque'));
      const { cases } = await runSingle(files, site => approve(site));
      assert.equal(cases[0].script, '');
      assert.equal(cases[0].expected, 'exact-button-text @id:applyChanges = Active');
      assert.match(cases[0].migrationGap, /conflicts with repository/);
      assert.equal(cases[1].script, 'exact-button-text @id:applyChanges = Active');
    }
  }
});

test('mixed reviews recheck XML controls against local names and IDs in either order', async t => {
  const { tree } = repositoryTree(t);
  const mapped = check.replace('Local Caption', 'Existing Button');
  for (const operations of [[mapped, check], [check, mapped]]) {
    const action = script(['RepositoriesCollection.Add "base.xml"', ...operations].join('\n'));
    const base = tree('base.xml', [['Existing Button', 'first']]);
    const steps = operations.map(op => 'exact-button-text @id:' + (op === mapped ? 'first' : 'applyChanges') + ' = Active');
    for (const [name, id, conflict] of [
      ['Other', 'alternate', false],
      ['Existing Button', 'alternate', true],
      ['Other', 'first', true],
    ]) {
      const local = tree('Action0/Local.bdb.xml', [[name, id]]);
      const { cases } = await runSingle([action, base, local], site => approve(site));
      const [row] = await restoreCases(cases);
      assert.equal(row.script, conflict ? '' : steps.join(' | '));
      assert.equal(row.expected, steps.join('\n'));
      if (conflict) assert.match(row.migrationGap, /conflicts with repository/);
      for (const step of steps) assert.ok(row.sourceMap.includes(step));
      assert.doesNotMatch(saveQueue(cases), /Existing Button|Local Caption/);
    }
  }
});

test('a later action cannot contradict an earlier XML checkpoint in a reviewed workflow', async t => {
  const { tree } = repositoryTree(t);
  const action = script(['RepositoriesCollection.Add "base.xml"', check.replace('Local Caption', 'Existing Button'),
    check, 'RunAction "Load"'].join('\n'));
  const load = file('East/Load/Script.mts', 'RepositoriesCollection.Add "later.xml"');
  const base = tree('base.xml', [['Panel', 'shell'], ['Existing Button', 'first']]);
  const report = inventory([button('first'), button('applyChanges')], ['shell']);
  for (const name of ['Other', 'Existing Button']) {
    const later = tree('later.xml', [[name, 'alternate']]);
    const { cases } = await importFolder([action, load, base, later], data, {}, '', site => approve(site), report);
    for (const row of await restoreCases(cases)) {
      assert.equal(row.expected.split('\n').length, 2);
      if (name === 'Other') assert.equal(row.script, row.expected.replace('\n', ' | '));
      else {
        assert.equal(row.script, '');
        assert.match(row.migrationGap, /Script.mts:2 — Reviewed control conflicts with repository/);
      }
    }
  }
});

test('implicit repository evidence is captured before confirmation', async t => {
  const { tree } = repositoryTree(t);
  const local = tree('Action0/Local.bdb.xml', [['Other', 'alternate']]);
  await assert.rejects(runSingle([script(), local], site => {
    local.arrayBuffer = () => new Blob(['<Changed/>']).arrayBuffer();
    return approve(site);
  }), /Source evidence changed/);
});

test('a local export blocks a conflicting click even when the final checkpoint is missing', async t => {
  const { tree } = repositoryTree(t);
  const click = script(check.split('.CheckProperty')[0] + '.Click');
  for (const path of ['Action0/Local.bdb', 'Action0/Local.bdb.xml']) {
    const local = tree(path, [['Local Caption', 'alternate']]);
    const { cases: [row] } = await readUft([click, local], undefined, {}, '', site => approve(site));
    assert.match(row.migrationGap, /conflicts with repository/);
    assert.match(row.migrationGap, /Missing final exact checkpoint/);
  }
});
