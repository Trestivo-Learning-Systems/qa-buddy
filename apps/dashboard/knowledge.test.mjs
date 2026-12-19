import test from 'node:test';
import assert from 'node:assert/strict';
import { mountKnowledge } from './knowledge.js';
import { exitMigration, exitTrace } from '../runner/step-syntax.mjs';

test('retained learning restores the approved script and its reviewed migration together', async t => {
  const scenario = 'as reader: verified-exit lab @id:Surface within 4s row 2';
  const migration = exitMigration(scenario, [{
    source: 'Lab/Start/Script.mts · row 2', scenario,
    sourceMap: [
      'Lab/Start/Script.mts:1 RunAction',
      ...exitTrace(i => 'Lab/View/Script.mts:' + (i + 1), 5, 4),
      'Lab/View/Script.mts:7 ' + scenario,
    ],
  }]);
  assert.equal(migration[0].importedRows, 5);
  const approved = { version: 'demo', requirements: [], migration };
  const script = { value: '', addEventListener() {} };
  const listeners = {};
  const slot = {
    querySelector(selector) {
      return { addEventListener(type, callback) { listeners[selector] = callback; } };
    },
  };
  const previous = { document: globalThis.document, MutationObserver: globalThis.MutationObserver };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.document = { querySelector: () => slot };
  globalThis.MutationObserver = class { observe() {} };
  let restored;
  const learning = mountKnowledge({
    setup: { ...slot, addEventListener() {} }, review: { querySelector: () => script },
    values: () => ({ target: 'app:lab' }),
    api: async () => ({ approved, versions: [{ id: 'demo', script: 'see Draft', approvedScript: scenario }] }),
    migrationDetails: item => item.migration[0].source,
    restoreMigration(entries) { restored = exitMigration(script.value, entries); },
  });
  await Promise.resolve();
  listeners['[data-load-approved]']();
  assert.equal(script.value, scenario);
  assert.deepEqual(restored, migration);
  assert.equal(restored[0].approvedRows, 1);
  assert.deepEqual(learning.payload(), { knowledge: approved });
});
