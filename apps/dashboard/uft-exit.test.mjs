import test from 'node:test';
import assert from 'node:assert/strict';
import { readUft } from './uft.js';
import { exitMigration } from '../runner/step-syntax.mjs';
import { migrationBatch, classify, planManifest, restoreQueue, saveQueue } from './migration-cases.js';
import { parse } from '../api/workflow-parser.mjs';

const app = { kind: 'windows', target: 'app:lab', profiles: [{ id: 'reader', method: 'existing' }] };
const approval = { app, confirmed: true, label: 'Gallery', id: 'GalleryRoot', profile: 'reader' };
const source = `Option Explicit
Dim totalRows
Dim cursor
totalRows=DataTable.LocalSheet.GetRowCount()
cursor=1
While cursor<=totalRows
Login DataTable.LocalSheet.GetParameter("User"),DataTable.LocalSheet.GetParameter("Password")
SwfWindow("Gallery").Close()
AssertNotExists SwfWindow("Gallery"), 8
cursor=cursor+1
Wend
Logger micPass, "synthetic log", Null`;

function convert(body = source, review = approval, data = 'Iteration\n1\n2') {
  const script = (dir, text) => Object.assign(new File([text], 'Script.mts'),
    { webkitRelativePath: 'Lab/' + dir + '/Script.mts' });
  return readUft([script('Action0', 'RunAction "Browse", oneIteration'), script('Browse', body)],
    data && new File([data], 'rows.csv'), {}, '', undefined, undefined, review);
}

test('review every synthetic iteration independently and retain non-secret provenance', async () => {
  const { cases } = await convert();
  classify(cases, app);
  assert.deepEqual(cases.map(c => c.status), ['Review', 'Review']);
  for (const item of cases) {
    assert.equal(item.migrationGap, '');
    assert.match(item.sourceMap, /Browse\/Script.mts:9/);
    assert.match(item.sourceMap, /row count unknown.*rows: 2/);
    assert.doesNotMatch(JSON.stringify(item), /synthetic log|GetParameter/i);
    item.reviewed = true;
  }
  classify(cases, app);
  assert.deepEqual(cases.map(c => c.status), ['Ready', 'Ready']);
  const [plan] = planManifest('', cases).plans;
  const scenarios = parse(plan.sourceCases.map(c => c.scenario).join('\n'), app, 'standard');
  assert.deepEqual(scenarios.map(c => c.steps[0]), [1,2].map(n =>
    'verified-exit lab @id:GalleryRoot within 8s row ' + n));
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
  classify(restored, app);
  assert.equal(restored[0].status, 'Review');
});

test('a partial review counts only the selected iteration in the plan', async () => {
  const { cases } = await convert();
  for (const item of cases) {
    assert.match(item.sourceMap, /Imported synthetic rows: 2/);
    assert.doesNotMatch(item.sourceMap, /approved/i);
  }
  cases[1].reviewed = true;
  classify(cases, app);
  const [plan] = planManifest('', cases).plans;
  assert.deepEqual(plan.sourceCases.map(item => item.scenario), [cases[1].script]);
  const { text, migration } = migrationBatch('', cases.filter(item => item.status === 'Ready'));
  const evidence = exitMigration(text, migration.map(entry => ({ ...entry, approvedRows: 99 })));
  assert.deepEqual(evidence.map(e => [e.importedRows, e.approvedRows, e.row]), [[2, 1, 2]]);
});

test('reject incomplete approvals, substitutions and extra control flow', async () => {
  for (const change of [{ confirmed: false }, { profile: 'missing' }, { id: '' },
    { label: 'Other' }, { id: 'Token' }, { app: { ...app, kind: 'web' } }])
    assert.equal((await convert(source, { ...approval, ...change })).cases[0].script, '');
  for (const csv of [null, 'Iteration\n2', 'Example\n1'])
    assert.equal((await convert(source, approval, csv)).cases[0].script, '');
  for (const body of [source + '\nUnknownCall', source.replace('Login', 'If Login'),
    source.replace('cursor+1', 'cursor+2'), source.replace('8','31'),
    source.replace('Gallery','Elsewhere'), source.replace('Login', 'Unmapped')])
    assert.equal((await convert(body)).cases[0].script, '');
});

test('literal root IDs are authoritative and case sensitive', async () => {
  for (const label of ['AutomationId:=Canvas', 'automation id:=Canvas', 'title:=Canvas']) {
    const body = source.replaceAll('Gallery', label);
    for (const id of ['Other', 'canvas', 'Canvas']) {
      const { cases } = await convert(body, { ...approval, label, id });
      for (const item of cases) {
        if (id === 'Canvas' && !label.startsWith('title')) assert.match(item.script, /@id:Canvas /);
        else {
          assert.equal(item.script, '');
          assert.match(item.migrationGap, /root AutomationId/);
        }
      }
    }
  }
});

test('campaign handoff keeps reviewed links after staging and rejects stale evidence', async () => {
  const { cases } = await convert();
  for (const item of cases) item.reviewed = true;
  classify(cases, app);
  const { text, migration } = migrationBatch('', cases);
  const payload = JSON.parse(JSON.stringify({ script: text, migration }));
  const evidence = exitMigration(payload.script, payload.migration);
  assert.deepEqual(evidence.map(e => [e.originalRows, e.approvedRows, e.row]), [[null, 2, 1], [null, 2, 2]]);
  for (const [i, entry] of evidence.entries()) {
    assert.equal(entry.source, cases[i].source);
    assert.equal(entry.sourceMap.join('\n'), cases[i].sourceMap);
    assert.match(entry.sourceMap[0], /Action0\/Script.mts:1 RunAction/);
    assert.match(entry.sourceMap.join('\n'), /Browse\/Script.mts:9/);
    cases[i].staged = true;
  }
  const restored = await restoreQueue(new File([saveQueue(cases)], 'saved.json'));
  classify(restored, app);
  const manifest = planManifest('', restored);
  assert.deepEqual(manifest.plans, []);
  assert.deepEqual(manifest.staged.map(e => e.sourceMap), evidence.map(e => e.sourceMap));
  assert.equal(exitMigration(text.replace('8s', '7s'), migration), null);
  assert.equal(exitMigration(text, migration.slice(1)), null);
  assert.equal(exitMigration(text, migration.toReversed()), null);
  assert.equal(exitMigration(text, undefined), undefined);
});

test('exit source links must survive campaign validation before review', async () => {
  const script = (dir, body) => Object.assign(new File([body], 'Script.mts'),
    { webkitRelativePath: 'Lab/' + dir + '/Script.mts' });
  for (const [project, action, supported, descriptor = 'Suite.usr'] of [
    ['Suite [2]', 'Écran (1)', true],
    ['Suite+2', 'Browse', false],
    ['Suite', 'Browse&Verify', false],
    ['Suite', 'B'.repeat(256), false],
    ['Suite', 'Browse', false, 'Suite+2.usr'],
  ]) {
    const { cases } = await readUft([
      script(project + '/Action0', 'RunAction "View", oneIteration'),
      Object.assign(new File(['[Actions]\nView=' + action + '/Script.mts'], descriptor),
        { webkitRelativePath: 'Lab/' + project + '/' + descriptor }),
      script(project + '/' + action, source),
    ], new File(['Iteration\n1'], 'rows.csv'), {}, '', undefined, undefined, approval);
    const [item] = cases;
    item.reviewed = true;
    classify(cases, app);
    if (supported) {
      assert.equal(item.status, 'Ready', item.issue);
      const { text, migration } = migrationBatch('', cases);
      assert.equal(exitMigration(text, migration)[0].source, item.source);
    } else {
      assert.equal(item.status, 'Review');
      assert.match(item.migrationGap, /source links/);
      assert.equal(item.script, '');
      assert.equal(item.expected, '');
      assert.doesNotMatch(item.sourceMap, /verified-exit/);
      assert.ok(item.sourceMap.includes(action + '/Script.mts'));
      assert.deepEqual(planManifest('', cases).plans, []);
    }
  }
});
