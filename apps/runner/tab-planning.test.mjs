import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { loadCatalog } from './catalog.mjs';
import { tabPlanIssue, validStep } from './step-syntax.mjs';

test('Windows catalog exposes backend for tab planning without changing live step syntax', (t) => {
  const folder = mkdtempSync(resolve('.tab-catalog-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'apps.json');
  const app = { kind: 'windows', path: join(folder, 'Fixture.exe') };
  writeFileSync(file, JSON.stringify([{ ...app, id: 'legacy', backend: 'uia2' }, { ...app, id: 'default' }]));
  const [legacy, standard] = loadCatalog(file).map((entry) => entry.public);
  assert.equal(legacy.backend, 'uia2');
  assert.equal(standard.backend, 'uia3');
  const button = 'exact-button-text @id:Export = Print';
  for (const selector of ['@id:Workspace', '@scope:Main/Workspace']) {
    const step = 'exact-tab-selection ' + selector + ' = Project list';
    assert.ok(validStep(step, legacy));
    assert.match(tabPlanIssue([step, button], legacy), /UIA2.*UIA3/);
    assert.equal(tabPlanIssue([step], standard), '');
    assert.equal(tabPlanIssue([step]), '');
  }
  assert.equal(tabPlanIssue([button, 'exact-name @id:Footer = Ready'], legacy), '');
});

test('manual Windows tunnels cannot imply a verified tab backend', (t) => {
  const folder = mkdtempSync(resolve('.tab-remote-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'apps.json');
  const tokenEnv = 'PACK_RUNNER_TAB_FIXTURE_' + process.pid;
  process.env[tokenEnv] = 'x'.repeat(32);
  t.after(() => { delete process.env[tokenEnv]; });
  const entry = { id: 'manual', kind: 'windows', endpoint: 'http://127.0.0.1:4567', tokenEnv };
  writeFileSync(file, JSON.stringify([entry]));
  const app = loadCatalog(file)[0].public;
  assert.equal(app.remote, true);
  assert.equal(app.backend, undefined);
  const button = 'exact-button-text @id:Export = Print';
  assert.equal(tabPlanIssue([button], app), '');
  for (const selector of ['@id:Workspace', '@scope:Main/Workspace']) {
    const tab = 'exact-tab-selection ' + selector + ' = Project list';
    assert.match(tabPlanIssue([tab, button], app), /unknown.*UIA3/);
    assert.equal(tabPlanIssue([tab], { ...app, backend: 'uia3' }), '');
  }
  writeFileSync(file, JSON.stringify([{ ...entry, backend: 'uia3' }]));
  assert.throws(() => loadCatalog(file), /Windows runner/);
});
