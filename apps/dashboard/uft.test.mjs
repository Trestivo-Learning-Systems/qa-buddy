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
  const restored = await restoreQueue(new File([saveQueue(cases)], 'saved.json'));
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

test(
  'Windows protocol distinguishes exact record from prefix without resubmitting',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'uft-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const agent = join(dir, 'mock');
    await writeFile(
      agent,
      '#!/usr/bin/env node\n' +
        'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{' +
        'const {op,requestId,name,value}=JSON.parse(line); console.log(JSON.stringify({op,requestId,ok:true,backend:"uia3",pending:false,windowIdentity:"a".repeat(64),windowToken:"1",controls:[],text:"",candidates:1,cleanup:"closed",matched:op==="exactName" && name==="@id:result" && value==="QA-123"}))})',
      { mode: 0o700 },
    );
    const session = await openSession({ kind: 'windows', agent, path: 'demo' });
    try {
      await session.step('exact-name @id:result = QA-123');
      await assert.rejects(session.step('exact-name @id:result = QA-12'), /did not match/);
    } finally {
      await session.close();
    }
  },
);
