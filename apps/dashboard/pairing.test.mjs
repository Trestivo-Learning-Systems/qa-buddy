import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPairing, observeRunnerResponse } from './pairing.js';
import { tabPlanIssue } from '../runner/step-syntax.mjs';

async function pairedDashboard(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else delete globalThis.location;
  });
  globalThis.location = { origin: 'https://dashboard.invalid' };
  const target = 'app:workbench';
  const app = { target, kind: 'windows', remote: true, backend: 'uia3' };
  const other = { ...app, target: 'app:other' };
  const button = { dataset: { verify: target } };
  const notice = {};
  const form = { elements: { connection: { value: 'manual' }, endpoint: {} } };
  const root = {
    querySelector: (selector) => selector === '#pairStart' ? form : selector === '#pairCode' ? notice : {},
    querySelectorAll: (selector) => selector === '[data-verify]' ? [button] : [],
  };
  let backend, issues;
  await mountPairing(root, {
    appCatalog: () => [other, app],
    esc: String,
    async api(path, input) {
      if (path === 'pairing') return { runners: [app] };
      assert.equal(path, 'pairing/verify');
      assert.deepEqual(input, { target });
      assert.equal(app.backend, undefined);
      if (backend instanceof Error) throw backend;
      return { configured: true, backend, issues };
    },
  }).render();
  return {
    app,
    async verify(next, problems = []) {
      issues = problems;
      backend = next;
      await button.onclick();
      assert.equal(button.disabled, false);
      if (next instanceof Error) assert.equal(notice.textContent, next.message);
      else if (issues.length) assert.ok(notice.textContent.includes(issues[0]));
      else assert.match(notice.textContent, /connected and ready/);
      assert.equal(other.backend, 'uia3');
    },
  };
}

test('Verify refreshes only the paired target and clears stale backend evidence', async (t) => {
  const { app, verify } = await pairedDashboard(t);
  const issue = () => tabPlanIssue(['exact-tab-selection @id:Pages = Inventory'], app);
  assert.equal(issue(), '');
  await verify('uia2');
  assert.match(issue(), /UIA2.*UIA3/);
  await verify('uia3');
  assert.equal(issue(), '');
  await verify('uia3', ['Desktop unavailable']);
  assert.match(issue(), /unknown.*UIA3/);
  await verify('uia3');
  assert.equal(issue(), '');
  await verify(new Error('Status unavailable'));
  assert.match(issue(), /unknown.*UIA3/);
  await verify('uia3');
  assert.equal(issue(), '');
  await verify(undefined);
  assert.match(issue(), /unknown.*UIA3/);
});

test('migration drops previously ready tab cases from export after Verify changes backend', async (t) => {
  const { classify, planManifest } = await import('./migration-cases.js');
  const { app, verify } = await pairedDashboard(t);
  const cases = [
    { script: 'exact-tab-selection @id:Pages = Inventory', reviewed: true, selected: true },
    { script: 'exact-button-text @id:Print = Print', reviewed: true },
  ];
  function exported() {
    classify(cases, app);
    return planManifest('', cases).plans.flatMap((plan) => plan.sourceCases.map((item) => item.scenario));
  }
  assert.deepEqual(exported(), cases.map((item) => item.script));
  await verify('uia2');
  assert.deepEqual(exported(), [cases[1].script]);
  assert.equal(cases[0].status, 'Review');
  assert.equal(cases[0].selected, false);
  await verify('uia3');
  assert.deepEqual(exported(), cases.map((item) => item.script));
});

test('migration rechecks portable cases against the selected target before export', async () => {
  const { classify, planManifest, problem } = await import('./migration-cases.js');
  const scripts = [
    'exact-tab-selection @id:Workspace = Inventory',
    'exact-tab-selection @scope:Main/Workspace = Inventory | see Ready',
    'exact-button-text @id:Print = Print',
    'see Ready',
  ];
  const cases = scripts.map((script) => ({ script, reviewed: true }));
  function exported(app) {
    classify(cases, app);
    return planManifest('', cases).plans.flatMap((plan) => plan.sourceCases.map((item) => item.scenario));
  }
  assert.deepEqual(exported(), scripts);
  for (const kind of ['web', 'electron']) {
    const app = { kind };
    cases[0].selected = true;
    assert.deepEqual(exported(app), ['see Ready']);
    assert.match(cases[0].issue, /Windows UIA3/);
    assert.match(cases[1].issue, /Windows UIA3/);
    assert.equal(cases[0].selected, false);
    for (const item of cases.slice(0, 3)) {
      assert.equal(item.status, 'Review');
      assert.ok(problem(item.script, app));
    }
    assert.deepEqual(exported({ kind: 'windows', backend: 'uia3' }), scripts);
  }
  assert.deepEqual(exported(), scripts);
});

test('a conflicting live backend revokes dashboard readiness until verification', async (t) => {
  const { app, verify } = await pairedDashboard(t);
  const issue = () => tabPlanIssue(['exact-tab-selection @id:Pages = Inventory'], app);
  const { target } = app;
  const discovery = { action: 'discovery', target };
  observeRunnerResponse([app], 'intelligence', discovery, {});
  assert.equal(issue(), '');
  observeRunnerResponse([app], 'intelligence', discovery, { backend: 'uia2' });
  assert.match(issue(), /UIA2.*UIA3/);
  observeRunnerResponse([app], 'record/start', { target }, { controls: [], backend: 'uia3' });
  assert.match(issue(), /unknown.*UIA3/);
  await verify('uia3');
  observeRunnerResponse([app], 'record/step', {}, { controls: [], target, backend: 'uia2' });
  assert.match(issue(), /UIA2.*UIA3/);
  await verify('uia3');
  observeRunnerResponse([app], 'intelligence', { target }, { preview: { diagnostic: { backend: 'uia2' } } });
  assert.match(issue(), /UIA2.*UIA3/);
  await verify('uia3');
  observeRunnerResponse([app], 'record/step', {}, { controls: [], target, backend: 'unexpected' });
  assert.match(issue(), /unknown.*UIA3/);
});
