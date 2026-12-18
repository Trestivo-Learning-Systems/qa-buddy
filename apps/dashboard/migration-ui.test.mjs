import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

test('reviewed aliases apply only to the next UFT selection, even when reselecting the same folder', async (t) => {
  const port = 4192;
  const server = spawn(process.execPath, ['apps/dashboard/server.mjs'], {
    env: { ...process.env, DASHBOARD_PORT: String(port) },
  });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + port + '/');
  const result = await page.evaluate(async () => {
    const { mountMigration } = await import('/migration.js');
    mountMigration({ esc: (s) => s, apply: () => {}, existing: () => '' });
    const aliases = document.querySelector('#uftAliases');
    const folder = document.querySelector('#uftFolder');
    function files(input, entries) {
      const list = new DataTransfer();
      for (const [path, text] of Object.entries(entries)) {
        const file = new File([text], path.split('/').pop());
        Object.defineProperty(file, 'webkitRelativePath', { value: path });
        list.items.add(file);
      }
      input.files = list.files;
    }
    files(document.querySelector('#uftData'), { 'values.csv': 'Caption\nLit' });
    async function choose() {
      files(folder, {
        'Suite/Orchid/Action0/Script.mts': 'RunAction "AuditPanel", oneIteration',
        'Suite/Orchid/Action1/Script.mts':
          'SwfWindow("Orchid").SwfButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
      });
      await folder.onchange({ target: folder });
      return {
        notice: document.querySelector('#migrationNotice').textContent,
        aliases: aliases.value,
        counts: document.querySelector('#migrationCounts').textContent,
        script: document.querySelector('#caseEdit')?.value,
      };
    }
    aliases.value = 'incomplete';
    const invalid = await choose();
    aliases.value = 'AuditPanel = Suite/Orchid/Action1';
    const mapped = await choose();
    const unrelated = await choose();
    const { readUft } = await import('./uft.js');
    const project = {
      'Orchid/Action0/Script.mts': 'RunAction "AuditPanel", oneIteration',
      'Orchid/Action1/Script.mts':
        'Window("Orchid").WinButton("automationid:=lamp").CheckProperty "name", DataTable("Caption")',
    };
    async function preview(xml, extra = {}) {
      files(folder, { ...project, 'Orchid/Action1/ActionInfo.xml': xml, ...extra });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      return cases[0];
    }
    files(folder, {
      'Batch/One/Action0/Script.mts': 'RunAction "AuditPanel"',
      'Batch/Two/Action0/Script.mts': 'RunAction "AuditPanel"',
      'Batch/Shared/Action1/Script.mts': project['Orchid/Action1/Script.mts'],
      'Batch/Shared/Action1/ActionInfo.xml': '<ActionInfo Name="AuditPanel"/>',
    });
    const shared = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
    files(folder, {
      'Demo/Action0/Script.mts': 'RunAction "Révision (2)"',
      'Demo/Action1/Script.mts': project['Orchid/Action1/Script.mts'],
      'Demo/Action1/ActionInfo.xml': '<ActionInfo Name="Révision (2)"/>',
      'Demo/Révision (2)/Script.mts': project['Orchid/Action1/Script.mts'],
    });
    const unicode = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
    const repo =
      '<ObjectRepository><Object Name="Lamp"><Description><Property Name="AutomationId"><Value>privateLamp</Value></Property></Description></Object></ObjectRepository>';
    const sharedAction = 'SwfWindow("Panel").SwfButton("Lamp").CheckProperty "name", DataTable("Caption")';
    files(folder, {
      'Suite/One/Action0/Script.mts': 'RepositoriesCollection.Add "Local.xml"\nRunAction "Shared/Inspect"',
      'Suite/One/Local.xml': repo,
      'Suite/Shared/Inspect/Script.mts': sharedAction,
      'Suite/Two/Action0/Script.mts': project['Orchid/Action1/Script.mts'],
      'Suite/Two/Unused/Script.mts': sharedAction,
      'Suite/Two/Unused/ActionInfo.xml': '<ActionInfo Name="bad&quot;alias"/>',
      'Suite/Three/Action0/Script.mts': 'RepositoriesCollection.Add "Local.xml"\n' + sharedAction,
      'Suite/Three/Local.xml': repo,
    });
    const scoped = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
    const alternate = { 'Orchid/AuditPanel/Script.mts': project['Orchid/Action1/Script.mts'] };
    return {
      scoped: scoped.cases,
      unicode: unicode.cases[0],
      invalid,
      mapped,
      unrelated,
      shared: shared.cases.map((item) => item.script),
      metadata: await preview('<ActionInfo Name="AuditPanel"><Action Name="Other"/></ActionInfo>'),
      nested: await preview('<Container><ActionInfo Name="AuditPanel"/></Container>'),
      conflict: await preview('<ActionInfo Name="AuditPanel" LogicalName="Other"/>', alternate),
      split: await preview('<Action Name="AuditPanel"/>', {
        'Orchid/Action1/ActionInfo': '<ActionInfo ActionName="Other"/>',
      }),
    };
  });
  assert.deepEqual(result.shared, ['exact-name @id:lamp = Lit', 'exact-name @id:lamp = Lit']);
  assert.equal(result.scoped[0].script, '');
  assert.match(result.scoped[0].migrationGap, /Missing, ambiguous or sensitive control/);
  assert.equal(result.scoped[1].script, 'exact-name @id:lamp = Lit');
  assert.equal(result.scoped[2].script, 'exact-name @id:privateLamp = Lit');
  assert.match(result.unicode.migrationGap, /Ambiguous/);
  assert.equal(result.unicode.script, '');
  assert.match(result.invalid.notice, /Alias line 1/);
  assert.equal(result.invalid.aliases, '');
  assert.equal(result.metadata.script, 'exact-name @id:lamp = Lit');
  assert.match(result.nested.migrationGap, /Missing action/);
  for (const item of [result.conflict, result.split]) {
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Action0\/Script.mts:1 .*Ambiguous/);
  }
  assert.equal(result.mapped.aliases, '');
  assert.equal(result.mapped.script, 'exact-name @id:lamp = Lit', JSON.stringify(result));
  assert.match(result.unrelated.counts, /1 Ready · 1 Review/);
});
