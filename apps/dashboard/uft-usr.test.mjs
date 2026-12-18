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
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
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
