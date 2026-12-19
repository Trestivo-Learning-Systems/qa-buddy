import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreQueue, saveQueue, sealReview, prepareStaging, classify, planManifest } from './migration-cases.js';

const discovery = {
  kind: 'windows', target: 'desktop', inventories: [{ id: 'example' }],
  scan: { native: true, surface: 'windows', screens: [{
    provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false,
    controls: ['advance', 'plant', 'other'].map(automationId => ({ automationId, enabled: true, sensitive: false, treeUnique: true, controlType: 'Button' })),
  }] },
};

function assertPortable(result, original) {
  assert.deepEqual(result, original);
  const copy = { ...result, staged: false };
  classify([copy], { kind: 'windows' });
  assert.equal(copy.status, 'Ready');
  const [plan] = planManifest('', [copy]).plans;
  assert.equal(plan.sourceCases[0].scenario, original.script);
  assert.deepEqual(plan.sourceCases[0].sourceMap, original.sourceMap.split('\n'));
}

test('pre-review queues preserve repository links and every checkpoint and remain executable', async () => {
  const expected = 'exact-name @id:heading = Start\nexact-button-text @id:advance = Next';
  const sourceMap = [
    'Archive/Action0/Script.mts:1 Repository',
    'Archive/Action0/Script.mts:2 exact-name @id:heading = Start',
    'Archive/Action0/Script.mts:3 click @id:advance',
    'Archive/Action0/Script.mts:4 exact-button-text @id:advance = Next',
  ].join('\n');
  const item = {
    source: 'Archive/Action0/Script.mts · row 1', title: 'UFT Windows workflow',
    steps: sourceMap, sourceMap, expected, migrationGap: '', staged: true,
    script: 'exact-name @id:heading = Start | click @id:advance | exact-button-text @id:advance = Next',
  };
  // Construct the previous format independently of the current serializer.
  const confirm = (source, trace) => source === item.source && trace === item.sourceMap;
  const restore = (entry, verify) => restoreQueue(new File([JSON.stringify({
    format: 'qa-buddy-migration-1', cases: [entry],
  })], 'legacy.json'), verify);
  await assert.rejects(restoreQueue(new File([saveQueue([item])], 'legacy.json'), () => false), /source map/);
  await assert.rejects(restore(item), /source map/);
  const cases = await restore(item, confirm);
  assertPortable(cases[0], item);
  assertPortable((await restoreQueue(new File([saveQueue(cases)], 'again.json'), confirm))[0], item);
  await assert.rejects(restore({ ...item, expected: expected.split('\n')[1] }, () => true), /source map/);
  const marked = sourceMap.replace('Repository', 'Reviewed control Button');
  await assert.rejects(restore({ ...item, sourceMap: marked, steps: marked }, () => true), /source map/);
});

test('ordinary saved cases can describe UFT source locations in free text', async () => {
  const item = {
    source: 'notes.txt · case 1', title: 'Inspect the script',
    steps: 'Open the editor\nExample/Action0/Script.mts:2 click @id:example',
    script: 'see Editor', draft: 'see Script',
  };
  const cases = [item, { ...item, steps: item.steps.split('\n')[1] },
    { ...item, source: 'Action0/Script.mts · row 1', steps: 'Read the notes' }];
  assert.deepEqual(await restoreQueue(new File([saveQueue(cases)], 'notes.json')), cases);
});

test('renaming a source cannot turn a reviewed trace into an ordinary case', async () => {
  const path = 'Studio/Action0/Script.mts';
  const first = 'exact-button-text @id:apply = Apply';
  const last = 'exact-name @id:status = Ready';
  const trace = [path + ':1 Reviewed control Button', path + ':1 ' + first, path + ':2 ' + last].join('\n');
  const item = {
    source: path + ' · row 1 · reviewed controls', title: 'UFT Windows workflow with control review',
    steps: trace, sourceMap: trace, script: first + ' | ' + last, expected: first + '\n' + last,
    migrationGap: '', uftImportId: 'd'.repeat(32),
    uftRequirements: JSON.stringify([
      [path + ':1', 'Button', 'text', '@id:apply = Apply', null],
      [path + ':2', null, 'name', '@id:status = Ready', null],
    ]),
  };
  item.uftProof = await sealReview(item);
  const cases = [item];
  assert.deepEqual(await restoreQueue(new File([saveQueue(cases)], 'original.json')), cases);
  const [saved] = JSON.parse(saveQueue(cases)).cases;
  assert.ok(saved.uftProof);
  const [marker, encoded] = saved.steps.split('\n');
  assert.match(marker, /Reviewed control/);
  assert.match(encoded, /#review:L/);
  const [script, dropped] = saved.script.split(' | ');
  assert.equal(dropped, 'exact-name @id:status = Ready');
  const renamed = saved.source.replace(' · reviewed controls', ' · edited');
  const ordinary = { source: renamed, title: 'Edited', steps: script, script, expected: script };
  for (const change of [
    { title: saved.title, steps: saved.steps },
    { title: saved.title },
    { source: 'Edited · reviewed controls' },
    { steps: marker },
    { steps: encoded },
    { steps: cases[0].steps },
    { steps: saved.steps, draft: script, reviewed: true },
  ]) {
    const row = { ...ordinary, ...change };
    for (const rows of [[row], [...cases, row]]) {
      const file = new File([saveQueue(rows)], 'edited.json');
      await assert.rejects(restoreQueue(file, () => assert.fail('Unexpected legacy confirmation')), /source map/);
    }
  }
});

test('legacy syntax stays portable and mandatory trace verification detects coordinated edits', async () => {
  const path = 'Example/Action0/Script.mts';
  const source = path + ' · row 1';
  const script = 'exact-name @id:finish = Done';
  const steps = path + ':2 ' + script;
  const unsigned = { source, title: 'UFT Windows workflow', script, expected: script,
    steps, sourceMap: steps, migrationGap: '' };
  const restore = item => restoreQueue(new File([saveQueue([item])], 'queue.json'));
  const portable = { ...unsigned, steps: path + ':1 ' + script, sourceMap: path + ':1 ' + script };
  const first = 'exact-name @id:start = Begin';
  const trace = [path + ':1 Reviewed control Button', path + ':1 ' + first, steps].join('\n');
  const reviewed = {
    source: source + ' · reviewed controls', uftImportId: 'a'.repeat(32),
    steps: trace, sourceMap: trace, script: first + ' | ' + script,
    expected: first + '\n' + script, migrationGap: '',
    uftRequirements: JSON.stringify([
      [path + ':1', 'Button', 'name', '@id:start = Begin', null],
      [path + ':2', null, 'name', '@id:finish = Done', null],
    ]),
  };
  reviewed.uftProof = await sealReview(reviewed);
  assert.deepEqual(await restore(reviewed), [reviewed]);
  // The second assertion has an explicit selector and no review marker.
  for (const id of ['credentialField', 'paymentPIN', 'cardCVV2', 'cvcInput']) {
    const sensitive = JSON.parse(JSON.stringify(reviewed).replaceAll('@id:finish', '@id:' + id));
    sensitive.uftProof = await sealReview(sensitive);
    await assert.rejects(restore(sensitive), /source map/);
  }
  const document = { source: 'guide.txt · case 1', steps, script: 'see Guide', draft: 'see Notes' };
  const mixed = [document, reviewed];
  const savedMixed = saveQueue(mixed);
  assert.deepEqual(await restoreQueue(new File([savedMixed], 'mixed.json')), mixed);
  const independent = await import('./migration-cases.js?separateProfile');
  await assert.rejects(independent.restoreQueue(new File([savedMixed], 'mixed.json')), /source map/);
  const unreviewed = [document, portable];
  const legacyFile = new File([saveQueue(unreviewed)], 'portable.json');
  await assert.rejects(independent.restoreQueue(legacyFile), /source map/);
  assert.deepEqual(await independent.restoreQueue(legacyFile, (source, trace) =>
    source === portable.source && trace === portable.sourceMap), unreviewed);
  const saved = JSON.parse(saveQueue([reviewed])).cases[0];
  const retained = saved.sourceMap.split('\n').at(-1);
  const stripped = { ...unsigned, steps: retained, sourceMap: retained };
  for (const source of [unsigned.source, path + ' · row 9', 'Other/Action0/Script.mts · row 1'])
    await assert.rejects(restore({ ...stripped, source }), /source map/);
  for (const replacement of ['Elsewhere/', 'Example/']) {
    const renamed = JSON.parse(JSON.stringify(stripped).replaceAll('Example/', replacement));
    await assert.rejects(restore(renamed), /source map/);
    const retargeted = JSON.parse(JSON.stringify(renamed).replaceAll('@id:finish', '@id:archive'));
    await assert.rejects(restore(retargeted), /source map/);
  }
  // Normalize even the line syntax and remove every review field.
  const normalized = retained.replace('#review:L', ':');
  assert.equal(normalized, unsigned.sourceMap);
  const original = path + ':1 ' + first + '\n' + steps;
  const changed = original.replace('@id:start', '@id:other');
  for (const trace of [original, normalized, changed]) {
    const assertions = trace.split('\n').map(line => line.slice(line.indexOf(' ') + 1));
    const row = { ...unsigned, steps: trace, sourceMap: trace, reviewed: true,
      script: assertions.join(' | '), expected: assertions.join('\n') };
    for (const rows of [[row], [reviewed, row]]) {
      const file = new File([saveQueue(rows)], 'normalized.json');
      await assert.rejects(restoreQueue(file), /source map/);
      await assert.rejects(restoreQueue(file, async () => 'yes'), /source map/);
      const verified = restoreQueue(file, async (source, map) =>
        source === unsigned.source && map === original);
      if (trace === original) assert.deepEqual(await verified, rows);
      else await assert.rejects(verified, /source map/);
    }
  }
  for (const item of [portable, unsigned, { ...unsigned, source: path + ' · row 9' }]) {
    await assert.rejects(restore(item), /source map/);
    await assert.rejects(restore({ ...item, uftProof: reviewed.uftProof }), /source map/);
  }
});

test('review proofs protect targets and assertions and cannot be reused on another source', async () => {
  const path = 'Sample/Action0/Script.mts';
  const first = 'exact-button-text @id:save = Save';
  const last = 'exact-name @id:status = Complete';
  const trace = path + ':1 Reviewed control Button\n' + path + ':1 ' + first + '\n' + path + ':2 ' + last;
  const item = {
    source: path + ' · row 1 · reviewed controls', steps: trace, sourceMap: trace, staged: true,
    uftImportId: 'b'.repeat(32),
    uftRequirements: JSON.stringify([
      [path + ':1', 'Button', 'text', '@id:save = Save', null],
      [path + ':2', null, 'name', '@id:status = Complete', null],
    ]),
    expected: first + '\n' + last, script: first + ' | ' + last, migrationGap: '',
  };
  item.uftProof = await sealReview(item);
  const saved = saveQueue([item]);
  const restore = raw => restoreQueue(new File([raw], 'explicit.json'));
  assert.deepEqual(await restore(saved), [item]);
  await assert.rejects(restore(saveQueue([{ ...item, staged: false }])), /source map/);
  for (const [from, to] of [['Sample/', 'Moved/'], ['@id:save', '@id:cancel'], ['Complete', 'Pending']])
    await assert.rejects(restore(saved.replaceAll(from, to)), /source map/);
  const shortened = { ...item, steps: path + ':2 ' + last, sourceMap: path + ':2 ' + last,
    script: last, expected: last, reviewed: true };
  await assert.rejects(restore(saveQueue([shortened])), /source map/);
  delete shortened.uftProof;
  await assert.rejects(restore(saveQueue([shortened])), /source map/);
});

test('an explicit import cannot authorize an unsigned lookalike from another project', async () => {
  const { readUft } = await import('./uft.js');
  const csv = new File(['State\nReady'], 'states.csv');
  const folder = (root, target) => [Object.assign(new File([
    'SwfWindow("Panel").SwfButton("' + target + '").CheckProperty "text", DataTable("State")',
  ], 'Script.mts'), { webkitRelativePath: root + '/Garden/Action0/Script.mts' })];
  const explicit = await readUft(folder('First', 'automationid:=forward'), csv);
  const reviewed = await readUft(folder('Second', 'Continue'), csv, {}, '', site => ({
    site, controlType: 'Button', automationId: 'advance', confirmed: true,
  }), discovery);
  const [signed] = JSON.parse(saveQueue(reviewed.cases)).cases;
  assert.ok(signed.uftProof);
  const retarget = text => text.replaceAll('@id:advance', '@id:forward');
  const trace = retarget(signed.sourceMap.split('\n').at(-1).replace('#review:L', ':'));
  const stripped = {
    source: signed.source.replace(/ · reviewed controls$/, ''), title: 'UFT Windows workflow',
    steps: trace, sourceMap: trace, expected: retarget(signed.expected),
    script: retarget(signed.script), migrationGap: '',
  };
  assert.deepEqual([stripped], explicit.cases);
  for (const rows of [[stripped], [...reviewed.cases, stripped]]) {
    const file = new File([saveQueue(rows)], 'collision.json');
    await assert.rejects(restoreQueue(file), /source map/);
    const prompts = [];
    const restore = answer => restoreQueue(file, (source, map) => {
      prompts.push([source, map]);
      return answer;
    });
    await assert.rejects(restore(false), /source map/);
    assert.deepEqual(await restore(true), rows);
    await assert.rejects(restore(false), /source map/);
    assert.deepEqual(prompts, Array(3).fill([stripped.source, trace]));
  }
});

test('legacy traces cannot reuse review proofs across reloads and mixed selections', async t => {
  const { readUft } = await import('./uft.js');
  const path = 'Garden/Action0/Script.mts';
  const csv = new File(['State\nReady\nDone'], 'rows.csv');
  const line = 'SwfWindow("Panel").SwfButton("Local").CheckProperty "text", DataTable("State")';
  const folder = (name, body) => [Object.assign(new File([body], 'Script.mts'), {
    webkitRelativePath: name + '/' + path,
  })];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const accesses = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() {
    accesses.push('storage');
    throw Error('Storage unavailable');
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const body = [line, line.replace('"text"', '"name"')].join('\n');
  const { cases } = await readUft(folder('New', body), csv, {}, '', site => ({
    site, controlType: 'Button', automationId: 'plant', confirmed: true,
  }), discovery);
  assert.ok(cases.every(item => item.uftProof && item.script));
  const restore = (api, data) => api.restoreQueue(new File([data], 'queue.json'));
  const api = await import('./migration-cases.js');
  const reopened = await import('./migration-cases.js?reload');
  // A caller can verify an independent legacy trace at the same source location.
  const steps = cases[0].sourceMap.split('\n').filter(line => line.includes(' @id:'))
    .join('\n').replaceAll('@id:plant', '@id:other');
  const independent = {
    source: path + ' · row 1', title: 'UFT Windows workflow', steps, sourceMap: steps,
    script: cases[0].script.replaceAll('@id:plant', '@id:other'),
    expected: cases[0].expected.replaceAll('@id:plant', '@id:other'), migrationGap: '',
  };
  const queue = new File([saveQueue([independent])], 'independent.json');
  await assert.rejects(api.restoreQueue(queue, () => false), /source map/);
  assertPortable((await api.restoreQueue(queue, (source, trace) =>
    source === independent.source && trace === steps))[0], independent);
  const second = await readUft(folder('Second', body), csv, {}, '', site => ({
    site, controlType: 'Button', automationId: 'other', confirmed: true,
  }), discovery);
  assert.equal(second.cases[0].script, independent.script);
  await assert.rejects(api.restoreQueue(queue, () => false), /source map/);
  assertPortable((await api.restoreQueue(queue, (source, trace) =>
    source === independent.source && trace === steps))[0], independent);
  const mixed = new File([saveQueue([independent, ...second.cases])], 'mixed.json');
  assert.deepEqual(await api.restoreQueue(mixed, (source, trace) =>
    source === independent.source && trace === steps), [independent, ...second.cases]);
  for (const index of cases.keys()) {
    for (const id of ['plant', 'other']) {
      for (const value of [index ? 'Done' : 'Ready', 'Changed']) {
        const first = 'exact-button-text @id:' + id + ' = ' + value;
        const last = 'exact-name @id:' + id + ' = ' + value;
        for (const steps of [[first], [first, last], [last]]) {
          const trace = steps.map(step => path + (step === first ? ':1 ' : ':2 ') + step).join('\n');
          const legacy = {
            source: path + ' · row ' + (index + 1), title: 'UFT Windows workflow',
            steps: trace, sourceMap: trace, script: steps.join(' | '),
            expected: steps.join('\n'), migrationGap: '',
          };
          const data = JSON.stringify({ format: 'qa-buddy-migration-1', cases: [legacy] });
          // A complete legacy record carries no authority to reuse a review.
          const forged = { ...legacy, uftProof: cases[index].uftProof };
          for (const reader of [api, reopened]) {
            await assert.rejects(restore(reader, data), /source map/);
            await assert.rejects(restore(reader, saveQueue([forged])), /source map/);
          }
          await assert.rejects(restore(api, saveQueue([legacy, ...cases])), /source map/);
          await assert.rejects(restore(api, saveQueue([forged, ...cases])), /source map/);
          await assert.rejects(api.restoreQueue(new File([data], 'legacy.json'),
            (source, map) => { assert.equal(source, legacy.source); assert.equal(map, trace); return false; }), /source map/);
        }
      }
    }
    // Changing all assertions together still invalidates the original review.
    const saved = saveQueue(cases);
    await assert.rejects(restore(api, saved.replaceAll(index ? 'Done' : 'Ready', 'Changed')), /source map/);
  }
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  try {
    for (const reviewer of [undefined, () => assert.fail('Unexpected review')]) {
      const explicit = body.replaceAll('Local', 'automationid:=plant');
      const ordinary = await readUft(folder('Old', explicit), csv, {}, '', reviewer);
      assert.deepEqual(ordinary.cases.map(item => item.script), cases.map(item => item.script));
      assert.ok(ordinary.cases.every(item => !Object.hasOwn(item, 'uftProof')));
      await assert.rejects(restore(api, saveQueue(ordinary.cases)), /source map/);
      const saved = new File([saveQueue(ordinary.cases)], 'ordinary.json');
      const verified = await reopened.restoreQueue(saved, (source, trace) =>
        ordinary.cases.some(entry => entry.source === source && entry.sourceMap === trace));
      assert.deepEqual(verified, ordinary.cases);
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  }
  assert.deepEqual(accesses, []);
});

test('fresh sessions distinguish projects at one location and allow confirmed legacy imports without crypto', async t => {
  // Model the browser's persisted key and binary IndexedDB keys across module loads.
  const records = new Map();
  const keyOf = key => typeof key === 'string' ? key : Buffer.from(key).toString('hex');
  const store = {
    add(value, key) { records.set(keyOf(key), value); },
    put(value, key) { records.set(keyOf(key), value); return { result: key }; },
    get(key) {
      const request = { result: records.get(keyOf(key)) };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };
  const db = {
    createObjectStore: () => store,
    transaction() {
      const tx = { objectStore: () => store };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };
  let opens = 0;
  function override(name, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  override('window', {});
  override('indexedDB', { open() {
    opens++;
    const request = { result: db };
    queueMicrotask(() => {
      if (!records.size) request.onupgradeneeded();
      request.onsuccess();
    });
    return request;
  } });
  const writer = await import('./migration-cases.js?writer');
  const path = 'Action0/Script.mts';
  const source = path + ' · row 1';
  const step = 'exact-button-text @id:publish = Ready';
  const line = path + ':3 ' + step;
  const trace = path + ':3 Reviewed control Button\n' + line;
  const reviewed = {
    source: source + ' · reviewed controls', steps: trace, sourceMap: trace,
    uftImportId: 'e'.repeat(32), expected: step, script: step, migrationGap: '',
    uftRequirements: JSON.stringify([[path + ':3', 'Button', 'text', '@id:publish = Ready', null]]),
  };
  reviewed.uftProof = await writer.sealReview(reviewed);
  const unsigned = { source, title: 'UFT Windows workflow', steps: line, sourceMap: line,
    script: step, expected: step, migrationGap: '' };
  const independent = JSON.parse(JSON.stringify(unsigned).replaceAll('publish', 'preview'));
  const queue = item => new File([saveQueue([item])], 'saved.json');
  const reader = await import('./migration-cases.js?reader');
  assert.deepEqual(await reader.restoreQueue(queue(reviewed)), [reviewed]);
  await assert.rejects(reader.restoreQueue(queue(unsigned)), /source map/);
  const verify = async (api, candidate = independent) => {
    await assert.rejects(api.restoreQueue(queue(candidate), () => false), /source map/);
    let calls = 0;
    const result = await api.restoreQueue(queue(candidate), (location, map) => {
      calls++;
      return location === source && map === candidate.sourceMap;
    });
    assert.equal(calls, 1);
    assertPortable(result[0], candidate);
  };
  await verify(writer);
  await assert.rejects(writer.restoreQueue(queue(unsigned)), /source map/);
  await verify(reader);
  await verify(reader, unsigned);
  await verify(writer, unsigned);
  const sharedStep = {
    ...independent, steps: line + '\n' + independent.steps.replace(':3 ', ':4 '), sourceMap: line + '\n' + independent.steps.replace(':3 ', ':4 '),
    script: step + ' | ' + independent.script, expected: step + '\n' + independent.expected,
  };
  assertPortable((await writer.restoreQueue(queue(sharedStep), () => true))[0], sharedStep);
  assertPortable((await reader.restoreQueue(queue(sharedStep), () => true))[0], sharedStep);
  assert.equal(opens, 2);
  override('crypto', undefined);
  const withoutCrypto = await import('./migration-cases.js?insecure');
  await verify(withoutCrypto);
  await assert.rejects(withoutCrypto.restoreQueue(queue(reviewed), () => true), /source map/);
  assert.equal(opens, 2);
});

test('a reviewed selection requires every signed row even when the selection list is edited', async () => {
  const path = 'Studio/Action0/Script.mts';
  const rows = ['Begin', 'Continue', 'Finish'].map((value, index) => {
    const script = 'exact-button-text @id:next = ' + value;
    const trace = path + ':1 Reviewed control Button\n' + path + ':1 ' + script;
    return {
      source: path + ' · row ' + (index + 1) + ' · reviewed controls',
      uftImportId: 'c'.repeat(32), steps: trace, sourceMap: trace, script, expected: script,
      migrationGap: '', uftRequirements: JSON.stringify([
        [path + ':1', 'Button', 'text', '@id:next = ' + value, null],
      ]),
    };
  });
  for (const [index, row] of rows.entries()) row.uftProof = await sealReview(row, index, rows.length);
  const saved = saveQueue(rows);
  const restore = data => restoreQueue(new File([JSON.stringify(data)], 'selection.json'), () => true);
  assert.deepEqual(await restore(JSON.parse(saved)), rows);
  for (const index of rows.keys()) {
    const queue = JSON.parse(saved);
    queue.cases[index].staged = true;
    await assert.rejects(restore(queue), /source map/);
    delete queue.cases[index].staged;
    queue.cases.splice(index, 1);
    queue.selections.splice(index, 1);
    await assert.rejects(restore(queue), /source map/);
    await assert.rejects(restore(JSON.parse(saveQueue(rows.filter((_, i) => i !== index)))), /source map/);
  }
  const reopened = await restore(JSON.parse(saved));
  const stage = await prepareStaging(reopened, [reopened[1]], true);
  stage();
  const staged = await restore(JSON.parse(saveQueue(reopened)));
  classify(staged, { kind: 'windows' });
  assert.equal(staged[1].status, 'Added');
  const undo = await prepareStaging(staged, [staged[1]], false);
  undo();
  const returned = await restore(JSON.parse(saveQueue(staged)));
  classify(returned, { kind: 'windows' }, new Set(returned));
  assert.deepEqual(planManifest('', returned).plans.flatMap(plan => plan.sourceCases.map(row => row.scenario)),
    rows.map(row => row.script));
  const duplicate = JSON.parse(saved);
  duplicate.cases[1] = duplicate.cases[0];
  await assert.rejects(restore(duplicate), /source map/);
});
