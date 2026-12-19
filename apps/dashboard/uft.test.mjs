import test from 'node:test';
import assert from 'node:assert/strict';
import { readUft } from './uft.js';
import { classify, planManifest, saveQueue, restoreQueue } from './migration-cases.js';
import { openSession } from '../runner/engine.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function action(folder, text) {
  const f = new File([text], 'Script.mts');
  return Object.assign(f, { webkitRelativePath: 'Demo/' + folder + '/Script.mts' });
}
function selected(path, text) {
  const f = new File([text], path.split('/').at(-1));
  return Object.assign(f, { webkitRelativePath: path });
}
const entry = action(
  'Action0',
  'RunAction "Login", oneIteration\nRunAction "Search", oneIteration, DataTable("Query", dtGlobalSheet)',
);
const login = action('Login', 'Window("Demo").WinButton("automationid:=guest").Click');
const search = action(
  'Search',
  'Window("Demo").WinEdit("automationid:=query").Set Parameter("Input")\nWindow("Demo").WinButton("automationid:=go").Click\nWindow("Demo").WinObject("automationid:=result").CheckProperty "name", DataTable("Record")',
);
const csv = new File(['Query,Record\nSample,QA-123\nOther,QA-12'], 'synthetic.csv');

test('UFT keeps action order, separate rows and checkpoint links through queue export', async () => {
  const { cases } = await readUft([search, entry, login], csv);
  const restored = await restoreQueue(new File([saveQueue(cases)], 'saved.json'),
    (source, trace) => cases.some(item => item.source === source && item.sourceMap === trace));
  classify(restored);
  const [a, b] = planManifest('', restored).plans[0].sourceCases;
  assert.equal(
    a.scenario,
    'click @id:guest | fill @id:query = Sample | click @id:go | exact-name @id:result = QA-123',
  );
  assert.match(b.scenario, /Other .*QA-12$/);
  assert.match(a.sourceMap.at(-1), /Search\/Script.mts:3 exact-name/);
});

test('missing and unsupported dependencies block planning and suppress literals', async () => {
  for (const [files, reason] of [
    [[entry, search], /Action0\/Script.mts:1 .*Missing action/],
    [[entry, search, action('Login', 'RepositoriesCollection.Add "lost.tsr"')], /Missing object repository/],
    [[entry, search, action('Login', 'RunAction "Login"')], /Recursive/],
    [[entry, search, action('Login', 'RunAction dynamicName')], /Unsupported/],
    [
      [entry, search, action('Login', 'Window("App").WinEdit("automationid:=user").Set "PRIVATE"')],
      /withheld/,
    ],
  ]) {
    const { cases } = await readUft(files, csv);
    classify(cases);
    assert.match(cases[0].issue, reason);
    assert.doesNotMatch(JSON.stringify(cases), /PRIVATE/);
    assert.deepEqual(planManifest('', cases).plans, []);
  }
  await assert.rejects(readUft([action('Action0', 'export const x = 1;')]), /UFT/);
});

test('UFT resolves only reviewed or authoritative aliases within each selected project', async () => {
  const files = [
    selected('Suite/Orchid/Action0/Script.mts', 'RunAction "AuditPanel", oneIteration'),
    selected(
      'Suite/Orchid/Action1/Script.mts',
      'SwfWindow("Orchid").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
    ),
    selected('Suite/Other/Action0/Script.mts', 'RunAction "AuditPanel", oneIteration'),
    selected(
      'Suite/Other/Action1/Script.mts',
      'Window("Other").WinButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
    ),
  ];
  const input = new File(['Caption\nLit'], 'synthetic.csv');
  const { cases } = await readUft(files, input, { 'Suite/Orchid/Action1': ['AuditPanel'] });
  assert.equal(cases.length, 2);
  assert.equal(cases[0].script, 'exact-name @id:lamp = Lit');
  assert.match(cases[1].migrationGap, /Missing action/);
});

test('independent numbered actions retain their own aliases and source lines through export', async () => {
  const projects = ['North', 'South'];
  const files = projects.flatMap((project) => [
    selected(`Batch/${project}/Action0/Script.mts`, 'RunAction "Inspect"'),
    selected(
      `Batch/${project}/Action1/Script.mts`,
      `SwfWindow("Panel").SwfButton("automationid:=${project}").CheckProperty "name", DataTable("State")`,
    ),
  ]);
  const { cases } = await readUft(files.reverse(), new File(['State\nReady'], 'states.csv'), {
    'Batch/North/Action1': ['Inspect'],
    'Batch/South/Action1': ['Inspect'],
  });
  classify(cases);
  const exported = planManifest('', cases).plans.flatMap((plan) => plan.sourceCases);
  assert.equal(exported.length, 2);
  for (const project of projects) {
    const item = exported.find((entry) => entry.scenario === `exact-name @id:${project} = Ready`);
    assert.deepEqual(item.sourceMap, [
      `${project}/Action0/Script.mts:1 RunAction`,
      `${project}/Action0/Script.mts:1 mapped via reviewed alias`,
      `${project}/Action1/Script.mts:1 exact-name @id:${project} = Ready`,
    ]);
  }
});

test('UFT supports explicit selected-root shared paths and rejects ambiguous bindings', async () => {
  const input = new File(['Caption\nLit'], 'synthetic.csv');
  const shared = await readUft(
    [
      selected('Suite/Orchid/Action0/Script.mts', 'RunAction "Suite/Shared/Action2", oneIteration'),
      selected(
        'Suite/Shared/Action2/Script.mts',
        'SwfWindow("Orchid").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
      ),
    ],
    input,
  );
  assert.equal(shared.cases[0].script, 'exact-name @id:lamp = Lit');
  const ambiguous = await readUft(
    [
      selected('Suite/Orchid/Action0/Script.mts', 'RunAction "AuditPanel", oneIteration'),
      selected('Suite/Orchid/AuditPanel/Script.mts', 'Window("D").WinButton("automationid:=a").Click'),
      selected(
        'Suite/Orchid/Action1/Script.mts',
        'Window("D").WinButton("automationid:=b").CheckProperty "name", DataTable("Caption")',
      ),
    ],
    input,
    { 'Suite/Orchid/Action1': ['AuditPanel'] },
  );
  assert.match(ambiguous.cases[0].migrationGap, /Ambiguous reviewed action alias/);
});

test('UFT blocks cross-project paths, including folders with shared in the name', async () => {
  const { cases } = await readUft(
    [
      selected('Suite/A/Action0/Script.mts', 'RunAction "Suite/B/Shared/Action1"'),
      selected('Suite/B/Action0/Script.mts', 'RunAction "AuditPanel"'),
      selected(
        'Suite/B/Shared/Action1/Script.mts',
        'SwfWindow("D").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
      ),
    ],
    new File(['Caption\nLit'], 'values.csv'),
    { 'Suite/B/Shared/Action1': ['AuditPanel'] },
  );
  assert.match(cases[0].migrationGap, /A\/Action0\/Script.mts:1 .*Missing action/);
  assert.equal(cases[1].script, 'exact-name @id:lamp = Lit');
});

test('UFT differentiates absent checkpoints from checkpoints blocked by a dependency', async () => {
  const missing = await readUft([action('Action0', 'Window("D").WinButton("automationid:=lamp").Click')]);
  assert.match(missing.cases[0].migrationGap, /Missing final exact checkpoint/);
  const unreachable = await readUft([action('Action0', 'RunAction "Missing", oneIteration')]);
  assert.match(unreachable.cases[0].migrationGap, /Final checkpoint unknown/);
  const blocked = await readUft(
    [
      action(
        'Action0',
        'RunAction "Missing", oneIteration\nSwfWindow("D").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
      ),
    ],
    new File(['Caption\nLit'], 'values.csv'),
  );
  assert.match(blocked.cases[0].migrationGap, /Unreachable final exact checkpoint/);
  assert.equal(blocked.cases[0].script, '');
  const later = await readUft(
    [
      action(
        'Action0',
        'SwfWindow("Panel").SwfButton("automationid:=status").CheckProperty "name", DataTable("State")\nRunAction "Absent"',
      ),
    ],
    new File(['State\nReady'], 'states.csv'),
  );
  assert.equal(later.cases[0].script, '');
  assert.equal(later.cases[0].expected, 'exact-name @id:status = Ready');
  assert.match(later.cases[0].migrationGap, /Action0\/Script.mts:2 .*Missing action/);
  assert.match(later.cases[0].migrationGap, /Final checkpoint unknown/);
  assert.doesNotMatch(later.cases[0].migrationGap, /Unreachable|Missing final/);
  const unsupported = await readUft([
    action('Action0', 'SwfWindow("D").SwfButton("automationid:=lamp").CheckProperty "enabled", "PRIVATE"'),
  ]);
  assert.match(unsupported.cases[0].migrationGap, /Unsupported statement/);
  assert.match(unsupported.cases[0].migrationGap, /Unsupported property/);
  assert.doesNotMatch(unsupported.cases[0].migrationGap, /Missing final/);
  assert.doesNotMatch(JSON.stringify(unsupported), /PRIVATE/);
});

for (const backend of ['uia3', 'uia2'])
  test(
    backend + ' distinguishes exact record from prefix and recovers without resubmitting',
    { skip: process.platform === 'win32' },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'uft-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const agent = join(dir, 'mock.cjs');
      await writeFile(
        agent,
        '#!/usr/bin/env node\n' +
          'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{' +
          'const {op,requestId,name,value}=JSON.parse(line); console.log(JSON.stringify({op,requestId,ok:true,backend:"' +
          backend +
          '",pending:false,windowIdentity:"a".repeat(64),windowToken:"1",controls:[],text:"",candidates:1,cleanup:"closed",matched:' +
          '(op==="state.select-item" && name==="@scope:desk/ledger/region" && value==="North") || ' +
          '(op==="state.set-check" && name==="@id:archive" && value==="OFF") || ' +
          '(op==="state.set-radio" && name==="@id:local" && value==="ON") || ' +
          '(op==="scope.exactName" && name==="@scope:desk/ledger/balance" && value==="Paid") || (op==="exactButtonText" && name==="@id:apply" && value==="Apply now") || (op==="exactTabSelection" && name==="@id:views" && value==="History") || op==="exactName" && name==="@id:result" && value==="QA-123"}))})',
        { mode: 0o700 },
      );
      const session = await openSession({ kind: 'windows', backend, agent, path: 'demo' });
      try {
        for (const step of [
          'activate-fill @scope:desk/ledger/amount = 15',
          'submit @scope:desk/ledger/save -> Done',
          'submit Save -> @scope:desk/ledger/result',
          'shortcut F5 -> @scope:desk/ledger/result',
        ]) await assert.rejects(session.step(step), /Unsupported scoped/);
        await assert.rejects(session.step('available @scope:desk/ledger/save'), /Unsupported scoped/);
        for (const separator of [' ', '  ', ' \t']) {
          await assert.rejects(
            session.step('fill' + separator + '@scope:desk/ledger/amount = 15 = 20'),
            /Invalid scoped Windows target/,
          );
        }
        await session.step('select-item @scope:desk/ledger/region = North');
        await session.step('set-check @id:archive = OFF');
        await session.step('set-radio @id:local = ON');
        await session.step('fill @scope:desk/ledger/amount = 15');
        await session.step('click @scope:desk/ledger/save');
        await session.step('exact-name @scope:desk/ledger/balance = Paid');
        await assert.rejects(session.step('exact-name @scope:desk/ledger/balance = Pa'), /did not match/);
        await session.step('exact-button-text @id:apply = Apply now');
        await assert.rejects(session.step('exact-button-text @id:apply = Apply'), /did not match/);
        await session.step('exact-tab-selection @id:views = History');
        await assert.rejects(session.step('exact-tab-selection @id:views = Overview'), /did not match/);
        await session.step('exact-name @id:result = QA-123');
        await assert.rejects(session.step('exact-name @id:result = QA-12'), /did not match/);
        await session.step('exact-name @id:result = QA-123');
      } finally {
        await session.close();
      }
    },
  );

const panelCheck =
  'SwfWindow("Panel").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("State")';
const states = new File(['State\nReady\nIdle'], 'states.csv');

test('unreadable actions block only their callers and bad entry points stay isolated', async () => {
  const invalid = Uint8Array.of(0xc3, 0x28);
  const oversized = new Uint8Array(1024 * 1024 + 1);
  const unused = selected('Pack/Green/Action9/Script.mts', invalid);
  let reads = 0;
  unused.arrayBuffer = async () => {
    reads++;
    return invalid.buffer;
  };
  const { cases } = await readUft(
    [
      selected('Pack/Red/Action0/Script.mts', 'RunAction "Inspect"\n' + panelCheck),
      selected('Pack/Shared/Action2/Script.mts', invalid),
      selected('Pack/Orange/Action0/Script.mts', 'RunAction "Action1"'),
      selected('Pack/Orange/Action1/Script.mts', oversized),
      selected('Pack/Blue/Action0/Script.mts', invalid),
      selected('Pack/Green/Action0/Script.mts', panelCheck),
      unused,
      selected('Pack/Green/Unused/Script.mts', oversized),
    ],
    states,
    { 'Pack/Shared/Action2': ['Inspect'] },
  );
  assert.equal(reads, 0);
  assert.equal(cases.length, 8);
  assert.match(
    cases[0].migrationGap,
    /Red\/Action0\/Script.mts:1 .*Shared\/Action2\/Script.mts:1 .*encoding/,
  );
  assert.match(cases[0].migrationGap, /Unreachable final/);
  assert.match(cases[2].migrationGap, /Orange\/Action1\/Script.mts:1 .*exceeds 1 MB/);
  assert.match(cases[4].migrationGap, /Blue\/Action0\/Script.mts:1 .*encoding/);
  assert.ok(cases.slice(0, 6).every((item) => !item.script && item.migrationGap));
  classify(cases);
  assert.deepEqual(
    planManifest('', cases).plans.flatMap((plan) => plan.sourceCases.map((item) => item.scenario)),
    ['exact-name @id:lamp = Ready', 'exact-name @id:lamp = Idle'],
  );
});

test('nested expansion limits stop only the affected workflow and reset for every row', async () => {
  const padding = "' comment\n".repeat(26000);
  const { cases } = await readUft(
    [
      action('Large/Action0', 'RunAction "Action1"\nRunAction "Action1"\n' + panelCheck),
      action('Large/Action1', padding + panelCheck),
      action('Small/Action0', padding + panelCheck),
    ],
    states,
  );
  assert.equal(cases.length, 4);
  for (const item of cases.slice(0, 2)) {
    assert.match(item.migrationGap, /Large\/Action1\/Script.mts:\d+ .*Workflow limit/);
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.equal(item.sourceMap, '');
  }
  assert.deepEqual(
    cases.slice(2).map((item) => item.script),
    ['exact-name @id:lamp = Ready', 'exact-name @id:lamp = Idle'],
  );
});

test('a shared alias resolves independently of local conflicts and cycles', async () => {
  const { cases } = await readUft(
    [
      action('East/Action0', 'RunAction "Inspect"'),
      action('West/Action0', 'RunAction "Inspect"'),
      action('West/Action1', panelCheck),
      action('Central/Action0', 'RunAction "Start"'),
      action('Central/Action1', 'RunAction "Finish"'),
      action('Central/Action2', 'RunAction "Start"'),
      action('Shared/Action3', panelCheck),
    ],
    new File(['State\nReady'], 'state.csv'),
    {
      'Demo/Shared/Action3': ['Inspect'],
      'Demo/West/Action1': ['Inspect'],
      'Demo/Central/Action1': ['Start'],
      'Demo/Central/Action2': ['Finish'],
    },
  );
  assert.equal(cases[0].script, 'exact-name @id:lamp = Ready');
  assert.match(cases[0].sourceMap, /Shared\/Action3\/Script.mts:1 exact-name/);
  assert.match(cases[1].migrationGap, /West\/Action0\/Script.mts:1 .*Ambiguous/);
  assert.match(cases[2].migrationGap, /Central\/Action2\/Script.mts:1 .*Recursive/);
  assert.ok(cases.slice(1).every((item) => !item.script));
});

test('batch work and output limits preserve smaller independent workflows', async () => {
  const input = new File(['State\n' + Array(20).fill('Ready').join('\n')], 'states.csv');
  const large = action('Work/Action0', "' comment\n".repeat(4500) + panelCheck);
  const verbose = action(
    'Verbose/Action0',
    'Window("Panel").WinButton("automationid:=light").Click\n'.repeat(750) + panelCheck,
  );
  const small = action('Small/Action0', panelCheck);
  const { cases } = await readUft([large, verbose, small], input);
  assert.equal(cases.length, 60);
  assert.match(cases[0].migrationGap, /Workflow limit/);
  assert.match(cases[20].migrationGap, /output limit/);
  assert.ok(cases.slice(40).every((item) => item.script === 'exact-name @id:lamp = Ready'));
  assert.ok(saveQueue(cases).length < 4000000);
  await assert.rejects(
    readUft(
      Array.from({ length: 51 }, (_, i) => action('Test' + i + '/Action0', panelCheck)),
      input,
    ),
    /1,000 scenarios/,
  );
});

test('missing reviewed targets block only callers and retain source lines', async () => {
  const { cases, warnings } = await readUft(
    [
      selected('Batch/North/Action0/Script.mts', '\nRunAction "Inspect"'),
      selected('Batch/South/Action0/Script.mts', 'RunAction "Inspect"'),
      selected('Batch/South/Action1/Script.mts', panelCheck),
    ],
    new File(['State\nReady'], 'values.csv'),
    { 'Batch/North/Action1': ['Inspect'], 'Batch/South/Action1': ['Inspect'] },
  );
  assert.match(warnings[0], /missing action/);
  assert.match(cases[0].migrationGap, /North\/Action0\/Script.mts:2 .*Missing action/);
  assert.equal(cases[1].script, 'exact-name @id:lamp = Ready');
});

test('unscoped missing targets never fall back to a matching folder', async () => {
  const { cases } = await readUft(
    [
      action('Action0', 'RunAction "Inspect"'),
      action('Inspect', panelCheck),
      action('Other/Action0', panelCheck),
    ],
    new File(['State\nReady'], 'values.csv'),
    { 'Previous/Action1': ['Inspect'] },
  );
  assert.equal(cases[0].script, '');
  assert.match(cases[0].migrationGap, /Action0\/Script.mts:1 .*Ambiguous/);
  assert.equal(cases[1].script, 'exact-name @id:lamp = Ready');
});

test('top-level and nested projects can both call a shared reviewed action', async () => {
  const { cases } = await readUft(
    [
      action('Action0', 'RunAction "Inspect"'),
      action('Shared/Action1', panelCheck),
      action('Other/Action0', 'RunAction "Inspect"'),
    ],
    new File(['State\nReady'], 'values.csv'),
    { 'Demo/Shared/Action1': ['Inspect'] },
  );
  assert.deepEqual(
    cases.map((c) => c.script),
    Array(2).fill('exact-name @id:lamp = Ready'),
  );
});

test('nested shared actions never resolve through the calling project', async () => {
  const input = new File(['State\nReady'], 'states.csv');
  const files = [
    action('A/Action0', 'RunAction "Shared/Start"'),
    action('A/Action1', panelCheck),
    action('Shared/Start', 'RunAction "Action1"'),
  ];
  const blocked = await readUft(files, input);
  assert.match(blocked.cases[0].migrationGap, /Shared\/Start\/Script.mts:1 .*Missing action/);
  const valid = await readUft([...files, action('Shared/Action1', panelCheck)], input);
  assert.equal(valid.cases[0].script, 'exact-name @id:lamp = Ready');
  assert.match(valid.cases[0].sourceMap, /Shared\/Action1\/Script.mts/);
});

test('recorded window blocks match qualified calls through queue planning', async () => {
  const win = 'SwfWindow("Pilot\'s ""Board""")';
  const controls = [
    '.SwfEdit("automationid:=city").Set DataTable("City")',
    '.SwfButton("automationid:=apply").Click',
    '.SwfObject("automationid:=summary").CheckProperty "name", DataTable("Label")',
  ];
  const input = new File(['City,Label\nOslo,North-42'], 'cities.csv');
  const block = [
    'wItH ' + win + " ' note",
    "' ignored",
    ...controls.map((call) => '  ' + call + " ' omitted-marker \""),
    "End With ' done",
  ];
  const { cases } = await readUft([action('Action0', block.join('\r\n'))], input);
  const qualified = await readUft(
    [action('Action0', controls.map((call) => win + call + "' note").join('\n'))],
    input,
  );
  assert.equal(cases[0].script, qualified.cases[0].script);
  assert.doesNotMatch(JSON.stringify(cases), /omitted-marker/);
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'),
    (source, trace) => cases.some(item => item.source === source && item.sourceMap === trace));
  classify(restored);
  const [planned] = planManifest('', restored).plans[0].sourceCases;
  assert.equal(planned.scenario, 'fill @id:city = Oslo | click @id:apply | exact-name @id:summary = North-42');
  assert.match(planned.sourceMap[0], /Script.mts:3 fill/);
  assert.match(planned.sourceMap[1], /Script.mts:4 click/);
  assert.match(planned.sourceMap[2], /Script.mts:5 exact-name/);
});

test('recorded blocks stay local to each action and workflow', async () => {
  const start = 'With SwfWindow("Board")';
  const check = '.SwfObject("automationid:=summary").CheckProperty "name", DataTable("State")';
  const input = new File(['State\nDone'], 'states.csv');
  for (const [body, reason] of [
    [start + '\n' + check, /:1 .*Missing End With/],
    ['End With', /:1 .*Unmatched End With/],
    [start + '\n' + start, /:2 .*Missing End With/],
    ['With dynamicTarget', /:1 .*With target/],
    [start + '\nRunAction "Child"\nEnd With', /Child\/Script.mts:1 .*outside With/],
  ]) {
    const { cases } = await readUft([
      action('Broken/Action0', body),
      action('Broken/Child', check),
      action('Good/Action0', start + '\n' + check + '\nEnd With'),
    ], input);
    assert.match(cases[0].migrationGap, reason);
    assert.equal(cases[0].script, '');
    assert.equal(cases[1].script, 'exact-name @id:summary = Done');
  }
});

test('recorded unsupported constructs block planning with literal-free diagnostics', async () => {
  for (const [line, construct] of [
    ['.SwfCheckBox("hidden-marker").Set "ON"', 'SwfCheckBox.Set'],
    ['.SwfRadioButton("hidden-marker").Set', 'SwfRadioButton.Set'],
    ['.SwfComboBox("hidden-marker").Select 1', 'SwfComboBox.Select'],
    ['.SwfObject("hidden-marker").Type "text"', 'SwfObject.Type'],
    ['.Dialog("hidden-marker").WinButton("ok").Click', 'Dialog.WinButton.Click'],
    ['If .Dialog("hidden-marker").Exist Then', 'If Dialog.Exist'],
    ['While True', 'While'],
    ['Wend', 'Wend'],
    ['Wait 3', 'Wait'],
    ['.SwfObject("automationid:=lamp").CheckProperty "enabled", "hidden-marker"', 'SwfObject.CheckProperty'],
  ]) {
    const body = ['With SwfWindow("Board")', line, 'End With', panelCheck].join('\n');
    const { cases } = await readUft([action('Action0', body)], new File(['State\nDone'], 'states.csv'));
    assert.match(cases[0].migrationGap, /Script.mts:2 .*Unsupported/);
    assert.ok(cases[0].migrationGap.includes(construct));
    assert.match(cases[0].migrationGap, /Unreachable final exact checkpoint/);
    assert.doesNotMatch(JSON.stringify(cases), /hidden-marker/);
    classify(cases);
    assert.deepEqual(planManifest('', cases).plans, []);
  }
});

test('recorded action calls preserve quoted apostrophes and require bound inputs', async () => {
  const child = action('Pilot\'s Panel', [
    'With SwfWindow("Board")',
    '.SwfEdit("automationid:=town").Set Parameter("Input")',
    'End With',
  ].join('\n'));
  for (const [bound, sameRoot] of [[true, true], [false, true], [true, false], [false, false]]) {
    const call = 'RunAction "Pilot\'s Panel", oneIteration' + (bound ? ', DataTable("State")' : '');
    const checkpoint = sameRoot ? panelCheck.replace('"Panel"', '"Board"') : panelCheck;
    const root = action('Action0', [call + " ' note", checkpoint].join('\n'));
    const { cases } = await readUft([root, child], states);
    if (bound && sameRoot) assert.equal(cases[0].script, 'fill @id:town = Ready | exact-name @id:lamp = Ready');
    else {
      assert.equal(cases[0].script, '');
      if (!bound) assert.match(cases[0].migrationGap, /Script.mts:2 .*Parameter/);
      if (!sameRoot) assert.match(cases[0].migrationGap, /Action0\/Script.mts:2 .*Different window root/);
    }
  }
});

test('WinForms property assertions retain typed steps and source lines through export', async () => {
  const file = action('Action0', [
    'With SwfWindow("Workbench")',
    '.SwfButton("automationid:=apply").CheckProperty "Text", DataTable("Caption")',
    '.SwfTab("automationid:=views").CheckProperty "Selection", DataTable("Page", dtGlobalSheet)',
    'End With',
  ].join('\n'));
  const data = new File(['Caption,Page\nApply now,History\nApply,Overview'], 'sample.csv');
  const { cases } = await readUft([file], data);
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'),
    (source, trace) => cases.some(item => item.source === source && item.sourceMap === trace));
  classify(restored);
  const [first, second] = planManifest('', restored).plans[0].sourceCases;
  assert.equal(first.scenario, 'exact-button-text @id:apply = Apply now | exact-tab-selection @id:views = History');
  assert.equal(second.scenario, 'exact-button-text @id:apply = Apply | exact-tab-selection @id:views = Overview');
  assert.match(first.sourceMap[0], /Script.mts:2 exact-button-text/);
  assert.match(first.sourceMap[1], /Script.mts:3 exact-tab-selection/);
  assert.equal(cases[0].expected, first.scenario.replace(' | ', '\n'));
  classify(restored, { kind: 'windows', backend: 'uia2' });
  assert.equal(planManifest('', restored).plans.length, 0);
  for (const item of restored) {
    assert.equal(item.status, 'Review');
    assert.match(item.issue, /UIA3/);
    assert.equal(item.selected, false);
  }
  classify(restored, { kind: 'windows', remote: true });
  assert.equal(planManifest('', restored).plans.length, 0);
  for (const item of restored) {
    assert.equal(item.status, 'Review');
    assert.match(item.issue, /unknown.*UIA3/);
  }
  classify(restored, { kind: 'windows', backend: 'uia3' });
  assert.equal(planManifest('', restored).plans[0].sourceCases[0].scenario, first.scenario);
});

test('literal checkpoint bindings require a reviewed line and never evaluate expressions', async () => {
  const prefix = 'SwfWindow("Workbench").SwfButton("automationid:=apply").CheckProperty ';
  const file = action('Action0', prefix + '"text", "withheld-sample"');
  const binding = 'Action0/Script.mts:1 = State';
  const bound = await readUft([file], states, {}, binding);
  assert.equal(bound.cases[0].script, 'exact-button-text @id:apply = Ready');
  assert.doesNotMatch(JSON.stringify(bound), /withheld-sample/);
  for (const result of [
    await readUft([file], states),
    await readUft([file], states, {}, 'Action0/Script.mts:2 = State'),
    await readUft([action('Action0', prefix + '"text", DataTable("Other")')], states),
    await readUft([action('Action0', prefix + '"text", "withheld-sample" & Fn()')], states, {}, binding),
  ]) {
    assert.equal(result.cases[0].script, '');
    assert.match(result.cases[0].migrationGap, /Unbound checkpoint data/);
    assert.doesNotMatch(JSON.stringify(result), /withheld-sample|Missing final/);
  }
});

test('standalone WinForms checks reject swapped properties and sensitive selectors', async () => {
  for (const [kind, property, operation, other] of [
    ['SwfButton', 'text', 'exact-button-text', 'selection'],
    ['SwfTab', 'selection', 'exact-tab-selection', 'text'],
  ]) {
    const source = (prop, id) => action('Action0',
      `SwfWindow("Workbench").${kind}("automationid:=${id}").CheckProperty "${prop}", DataTable("State")`);
    const { cases } = await readUft([source(property, 'target')], states);
    classify(cases);
    assert.deepEqual(planManifest('', cases).plans[0].sourceCases.map((item) => item.scenario),
      [operation + ' @id:target = Ready', operation + ' @id:target = Idle']);
    const swapped = await readUft([source(other, 'target')], states);
    assert.match(swapped.cases[0].migrationGap, /Unsupported property/);
    assert.doesNotMatch(swapped.cases[0].migrationGap, /Missing final/);
    for (const id of ['passwordField', 'ApiKey', 'OTP', 'credentialField', 'verification_code']) {
      const sensitive = await readUft([source(property, id)], states);
      for (const item of sensitive.cases) {
        assert.match(item.migrationGap, /sensitive control/);
        assert.doesNotMatch(item.migrationGap, /Missing final/);
        assert.equal(item.script, '');
        assert.ok(!JSON.stringify(item).includes(id));
      }
    }
  }
});

test('direct and literal-bound checkpoints reject sensitive CSV headers before creating traces', async () => {
  for (const column of [
    'verification_code', 'Recovery_Code', 'one_time_code', 'authenticatorCode',
    'security_code', 'user_2fa_code', 'mfaCode', 'OTP', 'apiKey', 'credential',
  ]) {
    const csv = new File([`Label,${column}\nSample,Example`], 'sample.csv');
    for (const control of [
      'SwfButton("automationid:=apply").CheckProperty "text"',
      'SwfTab("automationid:=views").CheckProperty "selection"',
    ]) {
      for (const [expression, binding] of [
        [`DataTable("${column}")`, ''],
        ['"withheld-sample"', `Action0/Script.mts:1 = ${column}`],
      ]) {
        const file = action('Action0', `SwfWindow("Workbench").${control}, ${expression}`);
        await assert.rejects(readUft([file], csv, {}, binding), {
          message: 'Use 1–100 synthetic rows with unique, non-secret column names.',
        });
      }
    }
  }
});

test('only checkpoint calls outside quoted text count toward the final assertion', async () => {
  const click = 'SwfWindow("Workbench").SwfButton("automationid:=apply").Click\n';
  for (const line of [
    'MsgBox "sample.CheckProperty"',
    'Log "sample ""quoted"" .CheckProperty ""text"", ""value"""',
    'Log "unterminated .CheckProperty',
    'SwfWindow("sample.CheckProperty").Unknown("label").Click',
    'Log "sample" \' target.CheckProperty "text", "value"',
  ]) {
    const { cases } = await readUft([action('Action0', click + line)]);
    assert.match(cases[0].migrationGap, /Missing final exact checkpoint/);
    assert.doesNotMatch(cases[0].migrationGap, /Unreachable/);
    assert.equal(cases[0].script, '');
  }
  const { cases } = await readUft([action('Action0',
    click + 'SwfWindow("sample").Unknown("label").CheckProperty "text", "value"')]);
  assert.match(cases[0].migrationGap, /Unreachable final exact checkpoint/);
  assert.doesNotMatch(cases[0].migrationGap, /Missing final/);
});

test('mapped child windows preserve scoped operations and restore the pinned window', async () => {
  const root = 'SwfWindow("automationid:=desk")';
  const child = '.SwfWindow("automationid:=ledger")';
  const calls = [
    '.SwfEdit("automationid:=amount").Set DataTable("State")',
    '.SwfButton("automationid:=save").Click',
    '.SwfTab("automationid:=pages").CheckProperty "selection", DataTable("State")',
  ];
  const check = '.SwfButton("automationid:=balance").CheckProperty "name", DataTable("State")';
  for (const [lines, first, last] of [
    [['With ' + root, 'With ' + child, ...calls, 'End With', check, 'End With'], 3, 7],
    [['With ' + root, ...calls.map(c => child + c), check, 'End With'], 2, 5],
    [[...calls.map(c => root + child + c), root + check], 1, 4],
  ]) {
    const { cases } = await readUft([action('Action0', lines.join('\n'))], states);
    const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'),
      (source, trace) => cases.some(item => item.source === source && item.sourceMap === trace));
    classify(restored);
    const [planned] = planManifest('', restored).plans[0].sourceCases;
    assert.equal(planned.scenario, 'fill @scope:desk/ledger/amount = Ready | click @scope:desk/ledger/save | exact-tab-selection @scope:desk/ledger/pages = Ready | exact-name @scope:desk/balance = Ready');
    assert.ok(planned.sourceMap[0].includes('Script.mts:' + first + ' fill'));
    assert.ok(planned.sourceMap.at(-1).includes('Script.mts:' + last + ' exact-name'));
  }
});

test('the same control ID retains its window path before and after End With', async () => {
  const lines = [
    'With Window("automationid:=desk")',
    'With .Window("automationid:=ledger")',
    '.WinButton("automationid:=action").Click',
    'End With',
    '.WinButton("automationid:=action").CheckProperty "name", DataTable("State")',
    'End With',
  ];
  const { cases: [item] } = await readUft([action('Action0', lines.join('\n'))], states);
  assert.equal(item.script, 'click @scope:desk/ledger/action | exact-name @scope:desk/action = Ready');
  assert.equal(item.expected, 'exact-name @scope:desk/action = Ready');
  assert.ok(item.sourceMap.includes('Script.mts:3 click'));
  assert.ok(item.sourceMap.includes('Script.mts:5 exact-name'));
});

test('an unmapped nested edit preserves the exact checkpoint on the pinned outer window', async () => {
  const root = 'SwfWindow("Workspace")';
  const child = '.SwfWindow("Drawer")';
  const edit = '.SwfEdit("automationid:=amount").Set DataTable("State")';
  const check = '.SwfButton("automationid:=balance").CheckProperty "name", DataTable("State")';
  for (const [lines, blocked, restored] of [
    [['With ' + root, 'With ' + child, edit, 'End With', check, 'End With'], 3, 5],
    [['With ' + root, child + edit, check, 'End With'], 2, 3],
    [[root + child + edit, root + check], 1, 2],
  ]) {
    const { cases: [item] } = await readUft([action('Action0', lines.join('\n'))], states);
    assert.equal(item.script, '');
    assert.equal(item.expected, 'exact-name @id:balance = Ready');
    assert.match(item.migrationGap, new RegExp('Script.mts:' + blocked + ' .*Map each window and control'));
    assert.doesNotMatch(item.migrationGap, /outside With|Unmatched|Missing End With|fully qualified/i);
    assert.ok(item.sourceMap.includes('Script.mts:' + restored + ' ' + item.expected));
    assert.doesNotMatch(item.sourceMap, /fill|amount/);
  }
});

test('invalid or unmapped scopes block affected lines without consuming outer blocks', async () => {
  const root = 'Window("automationid:=desk")';
  const child = '.Window("automationid:=ledger")';
  const check = '.WinButton("automationid:=finish").CheckProperty "name", DataTable("State")';
  for (const [inner, reason] of [
    [['With Window("elsewhere")', check, 'End With'], /Different window root/],
    [[root + child + '.WinButton("automationid:=save").Click', 'Window("elsewhere")' + check], /Different window root/],
    [['With dynamic', 'With ' + child, check, 'End With', 'End With'], /Unresolved With scope/],
    [['With .Window("broken"', check, 'End With'], /Unsupported With target/],
    [['With .Window("unmapped")', check, 'End With'], /:3 .*Map each window/],
    [[root + '.Window("unmapped")' + check], /:2 .*Map each window/],
    [[root + child.repeat(8) + check], /exceeds 8/],
    [[...Array(10).fill('With ' + child), check, ...Array(10).fill('End With')], /nesting exceeds/],
  ]) {
    const lines = ['With ' + root, ...inner, check, 'End With'];
    const { cases: [item] } = await readUft([action('Action0', lines.join('\n'))], states);
    assert.equal(item.script, '');
    assert.match(item.migrationGap, reason);
    assert.doesNotMatch(item.migrationGap, /outside With|Unmatched|Missing End With|unmapped|broken/);
    assert.equal(item.expected, 'exact-name @scope:desk/finish = Ready');
    assert.ok(item.sourceMap.includes('Script.mts:' + (lines.length - 1) + ' exact-name'));
  }
});

test('equivalent literal window descriptions share a root while IDs retain exact case', async () => {
  for (const id of ['desk', 'Desk']) {
    const lines = [
      'With Window("automationid:=desk")',
      '.WinButton("automationid:=save").Click',
      'Window("Automation Id:=' + id + '").WinObject("automationid:=status").CheckProperty "name", DataTable("State")',
      'End With',
    ];
    const { cases: [item] } = await readUft([action('Action0', lines.join('\n'))], states);
    if (id === 'desk')
      assert.equal(item.script, 'click @scope:desk/save | exact-name @scope:desk/status = Ready');
    else {
      assert.equal(item.script, '');
      assert.match(item.migrationGap, /Script.mts:3 .*Different window root/);
    }
  }
});

test('a mapped window root stays consistent across blocks and action calls', async () => {
  const desk = 'Window("automationid:=desk")';
  const other = 'Window("automationid:=archive")';
  const click = '.Window("automationid:=ledger").WinButton("automationid:=save").Click';
  const check = '.WinObject("automationid:=notice").CheckProperty "name", DataTable("State")';
  for (const lines of [
    ['With Window("Station")', '.WinButton("automationid:=save").Click', 'End With', 'Window("Annex")' + check],
    [desk + click, other + check],
    ['With ' + desk, click, 'End With', other + check],
    [desk + click, 'With ' + other, check, 'End With'],
    [other + '.WinButton("automationid:=save").Click', desk + click, desk + check],
    ['RunAction "Write"', other + check],
    [desk + click, 'Window("unresolved")' + check],
  ]) {
    const { cases: [item] } = await readUft([
      action('Action0', lines.join('\n')), action('Write', desk + click),
    ], states);
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Different window root/);
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.migrationGap, /archive|desk/);
  }
});

test('outer mutations verify the root before the first child checkpoint', async () => {
  const root = 'Window("automationid:=desk")';
  const body = [
    'With ' + root,
    '.WinEdit("automationid:=amount").Set DataTable("State")',
    '.WinButton("automationid:=save").Click',
    '.Window("automationid:=ledger").WinObject("automationid:=status").CheckProperty "name", DataTable("State")',
    'End With',
  ].join('\n');
  const { cases: [item] } = await readUft([action('Action0', body)], states);
  assert.equal(item.script, 'fill @scope:desk/amount = Ready | click @scope:desk/save | exact-name @scope:desk/ledger/status = Ready');
  for (const invalid of ['automationid:=bad id', 'automationid:=otp', 'name:=.*']) {
    const { cases: [blocked] } = await readUft([action('Action0', body.replace('automationid:=desk', invalid))], states);
    assert.equal(blocked.script, '');
    assert.match(blocked.migrationGap, /:2 .*Map each window/);
    assert.doesNotMatch(blocked.sourceMap, /@id:/);
  }
});

test('RunAction cannot switch unmapped windows during a pinned workflow', async () => {
  const click = '.WinButton("automationid:=submit").Click';
  const check = '.WinObject("automationid:=receipt").CheckProperty "name", DataTable("State")';
  const caller = ['With Window("Studio")', click, 'RunAction "Inspect"', check, 'End With'];
  for (const operation of [click, check]) {
    const { cases: [item] } = await readUft([
      action('Action0', caller.join('\n')),
      action('Inspect', 'Window("Workshop")' + operation),
    ], states);
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Inspect\/Script.mts:1 .*Different window root/);
    assert.doesNotMatch(item.sourceMap, /Inspect\/Script.mts/);
    assert.match(item.sourceMap, /Action0\/Script.mts:4 exact-name @id:receipt = Ready/);
    assert.equal(item.expected, 'exact-name @id:receipt = Ready');
  }
});

test('Forms state imports preserve scoped source links and block only unsupported rows', async () => {
  const script = [
    'With SwfWindow("automationid:=Main")',
    '.SwfComboBox("automationid:=Region").Select DataTable("Area")',
    '.SwfCheckBox("automationid:=Archive").Set DataTable("Keep")',
    '.SwfRadioButton("automationid:=Local").Set',
    '.SwfButton("automationid:=Finish").CheckProperty "name", DataTable("Result")',
    'End With',
  ];
  const data = new File(['Area,Keep,Result\nNorth,ON,Complete\nEast,Maybe,Complete\nWest,off,Complete'], 'cases.csv');
  const { cases } = await readUft([action('Action0', script.join('\n'))], data);
  assert.equal(cases[0].script, 'select-item @scope:Main/Region = North | set-check @scope:Main/Archive = ON | set-radio @scope:Main/Local = ON | exact-name @scope:Main/Finish = Complete');
  assert.match(cases[1].migrationGap, /Unreachable final exact checkpoint/);
  assert.match(cases[2].script, /Archive = OFF/);
  classify(cases);
  const [first] = planManifest('', cases).plans[0].sourceCases;
  assert.match(first.sourceMap[0], /Script.mts:2 select-item/);
  script.splice(4, 1);
  const missing = await readUft([action('Action0', script.join('\n'))], data);
  assert.match(missing.cases[0].migrationGap, /Missing final exact checkpoint/);
});

test('mapped Forms state operations still require supported synthetic bindings', async () => {
  const makeAction = line => action('Action0', [
    'With SwfWindow("Board")',
    line,
    '.SwfButton("automationid:=Finish").CheckProperty "name", DataTable("Result")',
    'End With',
  ].join('\n'));
  const data = new File(['Area,Result\nNorth,Complete'], 'cases.csv');
  const valid = await readUft([makeAction('.SwfComboBox("automationid:=Region").Select DataTable("Area")')], data);
  assert.equal(valid.cases[0].script, 'select-item @id:Region = North | exact-name @id:Finish = Complete');
  for (const line of [
    '.SwfComboBox("automationid:=Region").Select "North"',
    '.SwfComboBox("automationid:=Region").Select 0',
    '.SwfCheckBox("automationid:=Archive").Set "OFF"',
    '.SwfRadioButton("automationid:=Local").Set DataTable("Area")',
  ]) {
    const { cases } = await readUft([makeAction(line)], data);
    assert.equal(cases[0].script, '');
    assert.match(cases[0].migrationGap, /Unreachable final exact checkpoint/);
  }
});
