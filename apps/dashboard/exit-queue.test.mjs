import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, planManifest, restoreQueue, saveQueue } from './migration-cases.js';

test('restoring a partially added queue requires fresh review and preserves added iterations', async () => {
  const app = { kind: 'windows', target: 'app:lab', profiles: [{ id: 'reader', method: 'existing' }] };
  const cases = [1, 2].map(row => ({
    source: 'Iteration ' + row,
    script: 'as reader: verified-exit lab @id:GalleryRoot within 8s row ' + row,
  }));
  for (const item of cases) item.reviewed = true;
  cases[0].staged = true;
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
  classify(restored, app);
  assert.deepEqual(restored.map(item => item.status), ['Added', 'Review']);
  assert.deepEqual(restored.map(item => item.reviewed), [false, false]);
  assert.deepEqual(planManifest('', restored).plans, []);

  restored[1].reviewed = true;
  const duplicate = { ...restored[0], staged: false, reviewed: true };
  restored.push(duplicate);
  classify(restored, app);
  assert.equal(duplicate.status, 'Duplicate');
  assert.deepEqual(planManifest('', restored).plans[0].sourceCases.map(item => item.scenario),
    [cases[1].script]);
  restored[0].staged = false;
  classify(restored, app);
  assert.equal(restored[0].status, 'Review');
});

test('restored traces and campaign input reject unrecognized or inconsistent provenance', async () => {
  const { exitMigration, exitTrace } = await import('../runner/step-syntax.mjs');
  const scenario = 'as reader: verified-exit lab @id:Main within 4s row 2';
  const source = 'Action0/Script.mts · row 2';
  const call = 'Action0/Script.mts:2';
  const at = i => 'Action1/Script.mts:' + (i + 3);
  const trace = [call + ' RunAction', call + ' mapped via Demo.usr:7 automatic alias',
    call + ' mapped via ActionInfo metadata', ...exitTrace(at, 3, 4), at(6) + ' ' + scenario];
  const validate = sourceMap => exitMigration(scenario, [{ source, scenario, sourceMap }]);
  const restore = (sourceMap, extra = {}) => restoreQueue(new File([saveQueue([
    { source, script: scenario, sourceMap: sourceMap.join('\n'), ...extra },
  ])], 'queue.json'));
  assert.equal(validate(trace)[0].importedRows, 3);
  assert.equal(validate(trace)[0].approvedRows, 1);
  assert.equal((await restore(trace))[0].reviewed, false);
  for (const draft of ['', 'see Gallery', scenario.replace('Main', 'Other')]) {
    for (const staged of [true, false])
      await assert.rejects(restore(trace, { draft, staged, reviewed: true }), /Invalid draft/);
  }
  await assert.rejects(restore([]), /Invalid exit migration/);
  const manual = { source: 'Manual', script: 'see Gallery', draft: 'see Catalog' };
  assert.deepEqual(await restoreQueue(new File([saveQueue([manual])], 'queue.json')), [manual]);
  for (const changed of [
    trace.with(3, trace[3].replace('Imported synthetic', 'Approved synthetic')),
    ...trace.map((_, i) => trace.with(i, 'unrecognized annotation ' + trace[i])),
    trace.toSpliced(2, 0, 'unrecognized annotation'),
    trace.with(1, call + ' mapped via ../Demo.usr:7 automatic alias'),
    trace.with(2, call + ' mapped via other annotation'),
    trace.with(3, trace[3].replace('rows: 3', 'rows: 1')),
    trace.with(5, trace[5].replace('Action1', 'Action2')),
    trace.with(7, trace[7].replace('4s', '8s')),
    trace.with(-1, at(7) + ' ' + scenario),
    trace.toSpliced(4, 1),
  ]) {
    assert.equal(validate(changed), null);
    await assert.rejects(restore(changed), /Invalid exit migration/);
  }
});

test('iterations cannot disagree about the approved coverage of one loop', async () => {
  const { exitMigration, exitTrace } = await import('../runner/step-syntax.mjs');
  const entries = [1, 2].map(row => {
    const scenario = 'as reader: verified-exit lab @id:Main within 4s row ' + row;
    const at = i => 'Action1/Script.mts:' + (i + 1);
    return { scenario, source: 'Action0/Script.mts · row ' + row,
      sourceMap: ['Action0/Script.mts:1 RunAction', ...exitTrace(at, 2, 4), at(6) + ' ' + scenario] };
  });
  const script = entries.map(e => e.scenario).join('\n');
  assert.equal(exitMigration(script, entries).length, 2);
  entries[1].sourceMap[1] = entries[1].sourceMap[1].replace('rows: 2', 'rows: 3');
  assert.equal(exitMigration(script, entries), null);
});

test('identical exit commands retain separate source workflows and stage only compatible rows', async () => {
  const { exitMigration, exitTrace } = await import('../runner/step-syntax.mjs');
  const { migrationBatch } = await import('./migration-cases.js');
  const app = { kind: 'windows', target: 'app:lab', profiles: [{ id: 'reader', method: 'existing' }] };
  const cases = [1, 2].map(row => {
    const script = 'as reader: verified-exit lab @id:Main within 4s row ' + row;
    const at = i => 'Browse/Script.mts:' + (i + 1);
    return { script, source: 'Entry/Script.mts · row ' + row,
      sourceMap: ['Entry/Script.mts:1 RunAction', ...exitTrace(at, 2, 4), at(6) + ' ' + script].join('\n') };
  });
  const other = cases.map(item => ({
    ...item, sourceMap: item.sourceMap.replaceAll('Browse/Script.mts', 'Inspect/Script.mts'),
  }));
  const queue = [...cases, ...other, { ...cases[0] }];
  for (const item of queue) item.reviewed = true;
  classify(queue, app);
  assert.deepEqual(queue.map(item => item.status), ['Ready', 'Ready', 'Ready', 'Ready', 'Duplicate']);
  const plans = planManifest('', queue).plans;
  assert.deepEqual(plans.map(plan => plan.scenarios), [2, 2]);
  for (const plan of plans) {
    const text = plan.sourceCases.map(entry => entry.scenario).join('\n');
    assert.equal(exitMigration(text, plan.sourceCases)?.length, 2);
  }
  assert.throws(() => migrationBatch('', [cases[0], other[1]]), /separate campaign/);
  const first = migrationBatch('', [cases[0]]);
  assert.throws(() => migrationBatch(first.text, [other[1]], first.migration), /separate campaign/);
  const next = migrationBatch(first.text, [cases[1]], first.migration);
  assert.equal(exitMigration(next.text, [...first.migration, ...next.migration]).length, 2);
  cases[0].staged = true;
  classify(queue, app);
  assert.equal(other[0].status, 'Ready');
  assert.equal(queue.at(-1).status, 'Duplicate');
  assert.deepEqual(planManifest('', queue).plans.map(plan => plan.scenarios), [1, 2]);
});

test('manual exit edits survive reopening and require confirmation before planning', async () => {
  const app = { kind: 'windows', target: 'app:lab', profiles: [{ id: 'reader', method: 'existing' }] };
  const script = 'as reader: verified-exit lab @id:Main within 4s row 1';
  for (const draft of ['', 'see Gallery', script.replace('Main', 'Other')]) {
    const item = { source: 'Manual', script, draft, reviewed: true };
    const reopen = staged => restoreQueue(new File([saveQueue([{ ...item, staged }])], 'queue.json'));
    const restored = await reopen(false);
    assert.deepEqual(restored, [{ ...item, reviewed: false, staged: false }]);
    classify(restored, app);
    assert.equal(restored[0].status, 'Review');
    assert.deepEqual(planManifest('', restored).plans, []);
    await assert.rejects(reopen(true), /Invalid draft/);
  }
});
