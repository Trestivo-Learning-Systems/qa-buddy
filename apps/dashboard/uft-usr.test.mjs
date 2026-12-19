import test from 'node:test';
import assert from 'node:assert/strict';
import { readUft } from './uft.js';

function selected(path, text) {
  const file = new File([text], path.split('/').at(-1));
  return Object.assign(file, { webkitRelativePath: path });
}

const csv = () => new File(['Expected\nGo'], 'synthetic.csv');
const check = 'SwfWindow("Demo").SwfButton("automationid:=go").CheckProperty "name", DataTable("Expected")';

test('UFT imports a BOM and CRLF .usr Actions alias with descriptor provenance', async () => {
  const { cases } = await readUft(
    [
      selected(
        'Import/Suite/Demo.usr',
        '\ufeff[Actions]\r\nAction0=Action0\\Script.mts\r\nVerify panel=Action1\\Script.mts\r\n[Other]\r\nIgnore=Action2\\Script.mts\r\n',
      ),
      selected('Import/Suite/Action0/Script.mts', 'RunAction "Verify panel", oneIteration'),
      selected('Import/Suite/Action1/Script.mts', check),
    ],
    csv(),
  );
  assert.equal(cases.length, 1);
  assert.equal(cases[0].script, 'exact-name @id:go = Go');
  assert.match(cases[0].sourceMap, /Suite\/Demo\.usr:3/);
  assert.match(cases[0].sourceMap, /Suite\/Action1\/Script\.mts:1 exact-name/);
});

test('UFT keeps .usr aliases inside their nearest nested project', async () => {
  const { cases } = await readUft(
    [
      selected('Import/Suite/North/Test.usr', '[Actions]\nInspect=Action1\\Script.mts'),
      selected('Import/Suite/North/Action0/Script.mts', 'RunAction "Inspect", oneIteration'),
      selected('Import/Suite/North/Action1/Script.mts', check),
      selected('Import/Suite/South/Test.usr', '[Actions]\nInspect=Action1\\Script.mts'),
      selected('Import/Suite/South/Action0/Script.mts', 'RunAction "Inspect", oneIteration'),
      selected(
        'Import/Suite/South/Action1/Script.mts',
        'SwfWindow("Demo").SwfButton("automationid:=south").CheckProperty "name", DataTable("Expected")',
      ),
    ],
    csv(),
  );
  assert.equal(cases.length, 2);
  assert.equal(cases[0].script, 'exact-name @id:go = Go');
  assert.equal(cases[1].script, 'exact-name @id:south = Go');
  assert.match(cases[0].sourceMap, /Suite\/North\/Test\.usr:2/);
  assert.match(cases[1].sourceMap, /Suite\/South\/Test\.usr:2/);
});

test('UFT blocks aliases after an ambiguous .usr section boundary without leaking its target', async () => {
  const { cases } = await readUft(
    [
      selected(
        'Import/Suite/Test.usr',
        '[Actions]\nGood=Action1\\Script.mts\n[Other] ; 1=..\\PRIVATE\\Action2\\Script.mts\nPoison=Action1\\Script.mts',
      ),
      selected('Import/Suite/Action0/Script.mts', 'RunAction "Poison", oneIteration'),
      selected('Import/Suite/Action1/Script.mts', check),
    ],
    csv(),
  );
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Missing action|blocked/i);
  assert.doesNotMatch(JSON.stringify(cases), /PRIVATE/);
});

test('UFT blocks an ambiguous bracketed alias instead of falling back to a same-named folder', async () => {
  const { cases } = await readUft(
    [
      selected('Import/Suite/Test.usr', '[Actions]\n[Verify panel] ; 1=..\\PRIVATE\\Script.mts'),
      selected('Import/Suite/Action0/Script.mts', 'RunAction "Verify panel", oneIteration'),
      selected('Import/Suite/Verify panel/Script.mts', check),
    ],
    csv(),
  );
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Missing action|blocked|invalid/i);
  assert.doesNotMatch(JSON.stringify(cases), /PRIVATE/);
});

test('UFT reports every conflicting .usr declaration with its descriptor and line', async () => {
  const { cases } = await readUft(
    [
      selected('Import/Suite/First.usr', '[Actions]\nVerify=Action1\\Script.mts'),
      selected('Import/Suite/Second.usr', '[Actions]\nVerify=Action2\\Script.mts'),
      selected('Import/Suite/Action0/Script.mts', 'RunAction "Verify", oneIteration'),
      selected('Import/Suite/Action1/Script.mts', check),
      selected('Import/Suite/Action2/Script.mts', check),
    ],
    csv(),
  );
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Suite\/First\.usr:2/);
  assert.match(cases[0].migrationGap, /Suite\/Second\.usr:2/);
});

test('UFT records reviewed-alias provenance without overriding automatic mappings', async () => {
  const { cases } = await readUft(
    [
      selected('Import/Suite/Test.usr', '[Actions]\nAutomatic=Action1\\Script.mts'),
      selected(
        'Import/Suite/Action0/Script.mts',
        'RunAction "Automatic", oneIteration\nRunAction "Reviewed", oneIteration',
      ),
      selected('Import/Suite/Action1/Script.mts', check),
    ],
    csv(),
    { 'Import/Suite/Action1': ['Reviewed'] },
  );
  assert.equal(cases[0].script, 'exact-name @id:go = Go | exact-name @id:go = Go');
  assert.match(cases[0].sourceMap, /Suite\/Test\.usr:2/);
  assert.match(cases[0].sourceMap, /reviewed alias/);
});

test('bracketed and reviewed mappings retain all sources across queue restore and plan export', async () => {
  const { classify, planManifest, saveQueue, restoreQueue } = await import('./migration-cases.js');
  const descriptor =
    '\uFEFF[Actions]\r\n[Check Item]=.\\Action 1\\Script.mts\r\n[Other] # comment=value\r\nCheck Item=Action2\\Script.mts';
  const { cases } = await readUft(
    [
      selected('Sample/One.usr', Buffer.from(descriptor, 'utf16le')),
      selected('Sample/Two.usr', descriptor),
      selected('Sample/Action0/Script.mts', 'RunAction "Check Item", oneIteration'),
      selected('Sample/Action 1/Script.mts', check),
    ],
    csv(),
    { 'Sample/Action 1': ['Check Item'] },
  );
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'),
    (source, trace) => cases.some(item => item.source === source && item.sourceMap === trace));
  classify(restored);
  assert.equal(restored[0].status, 'Ready');
  const source = planManifest('', restored).plans[0].sourceCases[0];
  assert.equal(source.scenario, 'exact-name @id:go = Go');
  assert.match(source.sourceMap.join('\n'), /One.usr:2 automatic alias/);
  assert.match(source.sourceMap.join('\n'), /Two.usr:2 automatic alias/);
  assert.match(source.sourceMap.join('\n'), /reviewed alias/);
});

test('missing, escaping, absolute, nested and unsupported descriptor targets block direct fallback', async () => {
  for (const target of [
    'Missing\\Script.mts',
    '..\\PRIVATE\\Script.mts',
    'C:\\PRIVATE\\Script.mts',
    '\\\\host\\PRIVATE\\Script.mts',
    'Action1\\wrong.mts',
    'Child\\Action1\\Script.mts',
  ]) {
    const { cases } = await readUft(
      [
        selected('Suite/project.usr', '[Actions]\nAudit=' + target),
        selected('Suite/Action0/Script.mts', 'RunAction "Audit"'),
        selected('Suite/Audit/Script.mts', check),
        selected('Suite/Child/Action0/Script.mts', 'RunAction "Action1"'),
        selected('Suite/Child/Action1/Script.mts', check),
      ],
      csv(),
    );
    assert.equal(cases[0].script, '');
    assert.match(cases[0].migrationGap, /Action0\/Script.mts:1 .*project.usr:2/);
    assert.equal(cases[1].script, 'exact-name @id:go = Go');
    assert.doesNotMatch(JSON.stringify(cases), /PRIVATE/);
  }
});

test('numbered bracketed declarations cannot hide an invalid target or activate later sections', async () => {
  for (const symbol of ['#', ';']) {
    const { cases } = await readUft(
      [
        selected(
          'Suite/One.usr',
          '[Actions]\n[Panel] ' + symbol + ' 1=not-a-script\nUntrusted=Panel\\Script.mts',
        ),
        selected('Suite/Action0/Script.mts', 'RunAction "[Panel] ' + symbol + ' 1"\nRunAction "Untrusted"'),
        selected('Suite/[Panel] ' + symbol + ' 1/Script.mts', check),
        selected('Suite/Panel/Script.mts', check),
      ],
      csv(),
    );
    assert.equal(cases[0].script, '');
    assert.match(cases[0].migrationGap, /Blocked ambiguous/);
    assert.match(cases[0].migrationGap, /Script.mts:2 .*Missing action/);
  }
});

const externalName = 'Inspect [Library]';
const panelMetadata = '<ActionInfo Name="' + externalName + '"/>';

// Node has no DOMParser. Supply only the root attribute from this fixed XML fixture.
function usePanelMetadata(t, actionName = externalName) {
  const original = globalThis.DOMParser;
  globalThis.DOMParser = class {
    parseFromString(xml) {
      if (xml !== '<ActionInfo Name="' + actionName + '"/>') throw Error('Unexpected metadata fixture');
      return {
        querySelector: () => null,
        documentElement: {
          tagName: 'ActionInfo',
          getAttribute: (name) => name === 'Name' ? actionName : null,
        },
      };
    }
  };
  t.after(() => {
    if (original === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = original;
  });
}

const mapping = externalName + ' = Pack/Shared/Panel';
const argumentsList = 'DataTable("Code", dtGlobalSheet), DataTable("Label")';
const panel = [
  'Window("Sample").WinEdit("automationid:=item").Set Parameter("Item")',
  'Window("Sample").WinButton("automationid:=result").CheckProperty "name", Parameter("Caption")',
].join('\n');

async function externalImport(review = '', args = argumentsList, extra = [], path = 'Action3') {
  const { parseAliases } = await import('./migration.js');
  const { cases } = await readUft(
    [
      selected('Pack/Blue/Test.usr', '[Actions]\nOpen=Action3/Script.mts\n' + externalName + '=' + path + '/Script.mts'),
      selected('Pack/Blue/Action0/Script.mts', 'RunAction "Open"'),
      selected('Pack/Blue/Action3/Script.mts', '\nRunAction "' + externalName + '", oneIteration, ' + args),
      selected('Pack/Green/Action0/Script.mts', check),
      ...extra,
    ],
    new File(['Label,Expected,Code\nShown,Go,Pear'], 'rows.csv'),
    parseAliases(review),
  );
  assert.equal(cases[1].script, 'exact-name @id:go = Go');
  return cases[0];
}

test('qualified placeholders require one reviewed Shared action even with matching metadata', async (t) => {
  usePanelMetadata(t);
  const files = [
    selected('Pack/Shared/Panel/Script.mts', panel),
    selected('Pack/Shared/Panel/ActionInfo.xml', panelMetadata),
    selected('Pack/Shared/Other/Script.mts', check),
  ];
  const ambiguous = mapping + '\n' + externalName + ' = Pack/Shared/Other';
  for (const [item, reason] of [
    [await externalImport(), /Unresolved external action/],
    [await externalImport('', undefined, files), /Unresolved external action/],
    [await externalImport(ambiguous, undefined, files), /Ambiguous external action/],
    [await externalImport(externalName + ' = Pack/../Shared/Panel'), /Unresolved external action/],
    [await externalImport(mapping, undefined, files, '../Shared/Panel'), /unsafe/],
  ]) {
    assert.equal(item.script, '');
    assert.match(item.migrationGap, reason);
    assert.match(item.migrationGap, /Action3\/Script.mts:2 .*Test.usr:3/);
    assert.doesNotMatch(item.migrationGap, /recursive/i);
  }
});

test('consecutive qualifiers require review with a numbered placeholder or metadata alone', async (t) => {
  const name = 'Scan [Edition] [Catalog]';
  usePanelMetadata(t, name);
  for (const placeholder of [true, false]) {
    const files = [
      selected('Pack/Blue/Action0/Script.mts', 'RunAction "Begin"'),
      selected('Pack/Blue/Test.usr', '[Actions]\nBegin=Action4/Script.mts' +
        (placeholder ? '\n' + name + '=Action4/Script.mts' : '')),
      selected('Pack/Blue/Action4/Script.mts', 'RunAction "' + name + '"'),
    ];
    const shared = [
      selected('Pack/Shared/Panel/Script.mts', check),
      selected('Pack/Shared/Panel/ActionInfo.xml', '<ActionInfo Name="' + name + '"/>'),
    ];
    for (const selection of [files, files.concat(shared)]) {
      const [blocked] = (await readUft(selection, csv())).cases;
      assert.equal(blocked.script, '');
      assert.match(blocked.migrationGap, /Action4\/Script.mts:1 .*Unresolved external action/);
      if (placeholder) assert.match(blocked.migrationGap, /Test.usr:3/);
    }
    const [approved] = (await readUft(files.concat(shared), csv(), { 'Pack/Shared/Panel': [name] })).cases;
    assert.equal(approved.script, 'exact-name @id:go = Go', approved.migrationGap);
    assert.match(approved.sourceMap, /reviewed alias/);
  }
});

test('reviewed external inputs follow declaration order and preserve both sources', async () => {
  const files = [selected('Pack/Shared/Panel/Script.mts', panel)];
  const review = mapping + ' | Item, Caption';
  const item = await externalImport(review, undefined, files);
  assert.equal(item.script, 'fill @id:item = Pear | exact-name @id:result = Shown', item.migrationGap);
  assert.match(item.sourceMap, /Test.usr:3 automatic alias/);
  assert.match(item.sourceMap, /reviewed alias/);
  assert.match(item.sourceMap, /Shared\/Panel\/Script.mts:2/);
  for (const blocked of [
    await externalImport(mapping, undefined, files),
    await externalImport(review, 'DataTable("Code")', files),
    await externalImport(review, 'DataTable("Code"), "HiddenExample"', files),
    await externalImport(review, 'DataTable("Code"), Eval("HiddenExample")', files),
  ]) {
    assert.equal(blocked.script, '');
    assert.match(blocked.migrationGap, /declaration order/);
    assert.doesNotMatch(JSON.stringify(blocked), /HiddenExample/);
  }
});

test('a proven local descriptor cycle remains blocked at the closing call', async () => {
  const { cases } = await readUft([
    selected('Pack/Test.usr', '[Actions]\nRepeat=Action2/Script.mts'),
    selected('Pack/Action0/Script.mts', 'RunAction "Repeat"'),
    selected('Pack/Action2/Script.mts', 'RunAction "Repeat"'),
  ]);
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Action2\/Script.mts:1 .*Recursive.*Test.usr:2/);
});

test('a unique qualified descriptor stays local and cannot redirect a local cycle', async () => {
  const call = 'RunAction "' + externalName + '"';
  const files = [
    selected('Pack/Blue/Test.usr', '[Actions]\n' + externalName + '=Action4/Script.mts'),
    selected('Pack/Blue/Action0/Script.mts', call),
    selected('Pack/Shared/Panel/Script.mts', check),
  ];
  const local = (body) => [...files, selected('Pack/Blue/Action4/Script.mts', body)];
  const imported = await readUft(local(check), csv());
  assert.equal(imported.cases[0].script, 'exact-name @id:go = Go');
  assert.match(imported.cases[0].sourceMap, /Blue\/Action4\/Script.mts/);
  const cycle = await readUft(local(call), csv());
  assert.match(cycle.cases[0].migrationGap, /Action4\/Script.mts:1 .*Recursive.*Test.usr:2/);
  const conflict = await readUft(local(call), csv(), { 'Pack/Shared/Panel': [externalName] });
  assert.equal(conflict.cases[0].script, '');
  assert.match(conflict.cases[0].migrationGap, /Ambiguous.*Test.usr:2/);
});

test('distinct qualified names sharing a numbered target require review for either name', async () => {
  const names = [externalName, 'Inspect [Archive]'];
  for (const [index, name] of names.entries()) {
    const call = 'RunAction "' + name + '"';
    const files = [
      selected('Pack/Blue/Test.usr', '[Actions]\n' + names.map((n) => n + '=Action6/Script.mts').join('\n')),
      selected('Pack/Blue/Action0/Script.mts', 'RunAction "Action6"'),
      selected('Pack/Blue/Action6/Script.mts', call),
      selected('Pack/Shared/Panel/Script.mts', check),
    ];
    const blocked = (await readUft(files, csv())).cases[0];
    assert.equal(blocked.script, '');
    assert.match(blocked.migrationGap, /Action6\/Script.mts:1 .*Unresolved external action/);
    assert.ok(blocked.migrationGap.includes('Test.usr:' + (index + 2)));
    assert.doesNotMatch(blocked.migrationGap, /recursive/i);
    const approved = (await readUft(files, csv(), { 'Pack/Shared/Panel': [name] })).cases[0];
    assert.equal(approved.script, 'exact-name @id:go = Go', approved.migrationGap);
    assert.match(approved.sourceMap, /Shared\/Panel\/Script.mts:1/);
  }
});

test('case variants of one qualified name do not create a collision', async () => {
  const { cases } = await readUft([
    selected('Pack/Test.usr', '[Actions]\n' + externalName + '=Action6/Script.mts\n' +
      externalName.toUpperCase() + '=Action6/Script.mts'),
    selected('Pack/Action0/Script.mts', 'RunAction "' + externalName + '"'),
    selected('Pack/Action6/Script.mts', check),
  ], csv());
  assert.equal(cases[0].script, 'exact-name @id:go = Go', cases[0].migrationGap);
});

test('qualified calls without a descriptor require review even inside Shared', async (t) => {
  usePanelMetadata(t);
  const call = 'RunAction "' + externalName + '"';
  for (const nested of [false, true]) {
    const files = [
      selected('Pack/Blue/Action0/Script.mts', nested ? 'RunAction "Shared/Start"' : call),
      selected('Pack/Shared/Start/Script.mts', call),
      selected('Pack/Shared/Panel/Script.mts', check),
      selected('Pack/Shared/Panel/ActionInfo.xml', panelMetadata),
    ];
    const blocked = await readUft(files, csv());
    assert.equal(blocked.cases[0].script, '');
    assert.match(blocked.cases[0].migrationGap, /Unresolved external action/);
    assert.ok(blocked.cases[0].migrationGap.includes(nested ? 'Shared/Start/Script.mts:1' : 'Blue/Action0/Script.mts:1'));
    const approved = await readUft(files, csv(), { 'Pack/Shared/Panel': [externalName] });
    assert.match(approved.cases[0].sourceMap, /ActionInfo metadata/);
    assert.equal(approved.cases[0].script, 'exact-name @id:go = Go', approved.cases[0].migrationGap);
  }
});

test('reviewed qualified aliases without descriptors resolve only in their own project', async () => {
  const call = 'RunAction "' + externalName + '"';
  const files = [
    selected('Pack/Blue/Action0/Script.mts', call),
    selected('Pack/Blue/Action5/Script.mts', check),
    selected('Pack/Green/Action0/Script.mts', call),
    selected('Pack/Shared/Panel/Script.mts', check),
  ];
  const review = { 'Pack/Blue/Action5': [externalName] };
  const { cases } = await readUft(files, csv(), review);
  assert.equal(cases[0].script, 'exact-name @id:go = Go', cases[0].migrationGap);
  assert.match(cases[0].sourceMap, /reviewed alias/);
  assert.equal(cases[1].script, '');
  assert.match(cases[1].migrationGap, /Unresolved external action/);

  const conflict = await readUft(files, csv(), { ...review, 'Pack/Shared/Panel': [externalName] });
  assert.equal(conflict.cases[0].script, '');
  assert.match(conflict.cases[0].migrationGap, /Ambiguous/i);
  const cycle = await readUft(files, csv(), { 'Pack/Blue/Action0': [externalName] });
  assert.equal(cycle.cases[0].script, '');
  assert.match(cycle.cases[0].migrationGap, /Recursive/);
});

test('a reviewed local alias cannot override a numbered descriptor collision', async () => {
  const item = await externalImport(externalName + ' = Pack/Blue/Action3');
  assert.equal(item.script, '');
  assert.match(item.migrationGap, /Action3\/Script.mts:2 .*Ambiguous external action.*Test.usr:3/);
});

test('local metadata alone cannot establish a qualified descriptor', async (t) => {
  usePanelMetadata(t);
  const { cases } = await readUft([
    selected('Pack/Blue/Action0/Script.mts', 'RunAction "' + externalName + '"'),
    selected('Pack/Blue/Action5/ActionInfo.xml', panelMetadata),
    selected('Pack/Blue/Action5/Script.mts', check),
  ], csv());
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Action0\/Script.mts:1 .*external action.*ActionInfo metadata/);
});

test('approved shared calls preserve recursion checks and reject conflicting input orders', async () => {
  const review = mapping + ' | Item, Caption';
  const cycle = await externalImport(review, undefined, [
    selected('Pack/Shared/Panel/Script.mts', 'RunAction "' + externalName + '"'),
  ]);
  assert.equal(cycle.script, '');
  assert.match(cycle.migrationGap, /Shared\/Panel\/Script.mts:1 .*Recursive/);
  const conflict = await externalImport(review + '\n' + mapping + ' | Caption, Item', undefined, [
    selected('Pack/Shared/Panel/Script.mts', panel),
  ]);
  assert.equal(conflict.script, '');
  assert.match(conflict.migrationGap, /Action3\/Script.mts:2 .*declaration order.*Test.usr:3/);
});

test('explicit visible folder paths ending in brackets retain direct resolution', async () => {
  for (const [reference, folder] of [
    ['Steps/Verify [Local]', 'Blue/Steps/Verify [Local]'],
    ['Shared\\Verify [Common]', 'Shared/Verify [Common]'],
    ['Pack/Shared/Verify [Common]', 'Shared/Verify [Common]'],
  ]) {
    const { cases } = await readUft([
      selected('Pack/Blue/Action0/Script.mts', 'RunAction "' + reference + '"'),
      selected('Pack/' + folder + '/Script.mts', check),
    ], csv());
    assert.equal(cases[0].script, 'exact-name @id:go = Go', cases[0].migrationGap);
    assert.ok(cases[0].sourceMap.includes(folder + '/Script.mts'));
  }
});

test('reviewed input order belongs to the resolved action across aliases', async () => {
  const files = [selected('Pack/Shared/Panel/Script.mts', panel)];
  const other = 'Preview = pack/shared/PANEL | ';
  const review = mapping + ' | Item, Caption';
  for (const lines of [[review, other + 'Caption, Item'], [other + 'Caption, Item', review]]) {
    const blocked = await externalImport(lines.join('\n'), undefined, files);
    assert.equal(blocked.script, '');
    assert.match(blocked.migrationGap, /Action3\/Script.mts:2 .*declaration order.*Test.usr:3/);
  }
  for (const alias of [mapping, review]) {
    const valid = await externalImport(alias + '\n' + other + 'item, CAPTION', undefined, files);
    assert.equal(valid.script, 'fill @id:item = Pear | exact-name @id:result = Shown', valid.migrationGap);
  }
});

test('direct shared calls cannot bypass conflicting reviews of the same target', async () => {
  const { cases } = await readUft([
    selected('Pack/Blue/Action0/Script.mts', 'RunAction "Shared/Panel", oneIteration, ' + argumentsList),
    selected('Pack/Shared/Panel/Script.mts', panel),
  ], new File(['Code,Label\nPear,Shown'], 'rows.csv'), {
    'Pack/Shared/Panel': [
      { name: 'First', parameters: ['Item', 'Caption'] },
      { name: 'Second', parameters: ['Caption', 'Item'] },
    ],
  });
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Action0\/Script.mts:1 .*declaration order/);
});

test('multiple descriptor names for a named local action cannot redirect recursion', async () => {
  const files = [
    selected('Pack/Blue/Test.usr', '[Actions]\nOpen=Action3Local/Script.mts\n' +
      externalName + '=Action3Local/Script.mts'),
    selected('Pack/Blue/Action0/Script.mts', 'RunAction "Open"'),
    selected('Pack/Blue/Action3Local/Script.mts', 'RunAction "' + externalName + '"'),
    selected('Pack/Shared/Panel/Script.mts', check),
  ];
  for (const reviewed of [false, true]) {
    const aliases = reviewed ? { 'Pack/Shared/Panel': [externalName] } : {};
    const [item] = (await readUft(files, csv(), aliases)).cases;
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Action3Local\/Script.mts:1 .*Test.usr:3/);
    assert.match(item.migrationGap, reviewed ? /Ambiguous/ : /Recursive/);
  }
});

test('invalid reviewed inputs block only workflows calling the affected action', async () => {
  const files = [selected('Pack/Shared/Panel/Script.mts', panel)];
  for (const inputs of ['Item, Bad-Name', 'Item, ITEM', 'Item, ', '']) {
    const blocked = await externalImport(mapping + ' | ' + inputs, undefined, files);
    assert.equal(blocked.script, '');
    assert.match(blocked.migrationGap, /Action3\/Script.mts:2 .*declaration order.*Test.usr:3/);
  }
});
