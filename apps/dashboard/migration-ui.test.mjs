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
    const discovery = {
      target: 'desktop', kind: 'windows', inventories: [{ id: 'reviewed' }],
      scan: { native: true, surface: 'windows', screens: [{
        provider: 'uia3', digest: 'a'.repeat(64), partial: false, truncated: false,
        controls: ['alternate', 'secondChoice', 'privateLamp', 'lightSwitch'].map(automationId =>
          ({ automationId, controlType: 'Button', enabled: true, sensitive: false, treeUnique: true })),
      }] },
    };
    const { readUft: importFolder } = await import('./uft.js');
    const readUft = (files, csv, aliases, bindings, review) =>
      importFolder(files, csv, aliases, bindings, review, discovery);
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
    const repositoryCases = [];
    const objects = [
      ['Station', 'stationId'], ['Shelf', 'shelfId'], ['Indicator', 'indicatorId'],
    ].map(([name, id]) => `<Object Name="${name}"><Description><Property Name="AutomationId"><Value>${id}</Value></Property></Description></Object>`).join('');
    for (const mapping of [
      objects,
      ...['stationId', 'shelfId', 'indicatorId'].map(id =>
        objects.replace(/<Description>.*?<\/Description>/g, section =>
          section.includes(id) ? section.replaceAll('Description', 'Metadata') : section)),
      ...['station', 'sHElf', 'Indicator'].map(name => objects + `<Object Name="${name}"/>`),
      ...['stationId', 'shelfId', 'indicatorId'].map(id =>
        objects.replace(id, `<Expression>${id}</Expression>`)),
      objects.replace('indicatorId', 'indicator<Expression>Id</Expression>'),
      ...['stationId', 'shelfId', 'indicatorId'].flatMap(id => {
        const literal = '<Value>' + id + '</Value>';
        return ['extra' + literal, literal + ' extra', literal + '<![CDATA[extra]]>']
          .map(content => objects.replace(literal, content));
      }),
      objects.replace('<Value>', '<Value RegularExpression="1">'),
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': 'RepositoriesCollection.Add "Objects.xml"\n' +
          'Window("Station").Window("Shelf").WinObject("Indicator").CheckProperty "name", DataTable("Caption")',
        'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      repositoryCases.push(cases[0]);
    }
    const mappedOuter = [];
    const loadObjects = 'RepositoriesCollection.Add "Objects.xml"';
    const outerClick = 'Window("Station").WinButton("automationid:=apply").Click';
    const verifyChild = 'Window("Station").Window("Shelf").WinObject("Indicator").CheckProperty "name", DataTable("Caption")';
    const treeCases = [];
    const branch = (name, children = '') =>
      '<Object Name="' + name + '"><Description><Property Name="AutomationId"><Value>' +
      name.toLowerCase() + 'Id</Value></Property></Description><ChildObjects>' +
      children + '</ChildObjects></Object>';
    const indicator = branch('Indicator');
    const operationChecks = [];
    for (const extra of ['', branch('Unused')]) {
      for (const [id, property] of [
        ['DonkeyBadge', 'name'],
        ['DonkeyBadge', 'text'],
        ['PasswordBox', 'name'],
      ]) {
        files(folder, {
          'Demo/Action0/Script.mts': loadObjects + '\nWith SwfWindow("Station")\n' +
            '.SwfButton("Indicator").CheckProperty "' + property + '", DataTable("Caption")\nEnd With',
          'Demo/Objects.xml': '<ObjectRepository>' + indicator.replace('indicatorId', id) +
            extra + '</ObjectRepository>',
        });
        const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
        operationChecks.push(cases[0]);
      }
    }
    const shelf = branch('Shelf', indicator);
    const tree = branch('Station', shelf);
    const relative = ['With Window("Station")', 'With .Window("Shelf")',
      '.WinObject("Indicator").CheckProperty "name", DataTable("Caption")', 'End With', 'End With'].join('\n');
    for (const [mapping, body] of [
      [tree, verifyChild],
      [tree.replaceAll('<Value>', '\n  <Value>').replaceAll('</Value>', '</Value>\n'), relative],
      [tree, verifyChild.replace('Station', 'automationid:=stationId')],
      [branch('Station') + branch('Annex', shelf), verifyChild],
      [branch('Station', branch('Shelf') + branch('Bin', indicator)), relative],
      [branch('Station', branch('Shelf')) + branch('Annex', indicator), verifyChild],
      [tree, verifyChild.replace('.Window("Shelf")', '')],
      [tree, verifyChild.replace('Window("Station").', '')],
      [tree, verifyChild.replace('Station', 'automationid:=annexId')],
      [branch('Station', '<Object>' + shelf + '</Object>'), verifyChild],
      [branch('Station', branch('Shelf')) + indicator, verifyChild],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\n' + body,
        'Demo/Objects.xml': '<ObjectRepository>' + mapping + '</ObjectRepository>',
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      treeCases.push(cases[0]);
    }
    const literalAncestors = [];
    const literalPath = 'Window("automationid:=stationId").Window("automationid:=shelfId")';
    const namedCheck = '.WinObject("Indicator").CheckProperty "name", DataTable("Caption")';
    const controlCases = [];
    const aliasControl = branch('Beacon').replace('beaconId', 'indicatorId');
    const controls = indicator + aliasControl;
    const duplicateControls = branch('Station', branch('Shelf', controls));
    const levels = Array.from({ length: 8 }, (_, i) => 'Level' + i);
    const deepPath = levels.map(name => 'Window("' + name + '")').join('.');
    const deepTree = levels.reduceRight((children, name) => branch(name, children), controls);
    for (const [mapping, body, extra] of [
      [duplicateControls, verifyChild],
      [duplicateControls, relative],
      [duplicateControls, literalPath + namedCheck.replace('Indicator', 'automationid:=indicatorId')],
      [branch('Station', controls), 'Window("Station")' + namedCheck],
      [deepTree, deepPath + namedCheck],
      [tree, 'RepositoriesCollection.Add "Other.xml"\n' + literalPath + namedCheck,
        branch('Station', branch('Shelf', aliasControl))],
      [branch('Station', branch('Shelf', controls) + branch('Rack')),
        literalPath + '.WinButton("Beacon").Click\n' + literalPath + namedCheck],
      [objects + aliasControl, literalPath + '.WinButton("Beacon").Click\n' + literalPath + namedCheck],
      [branch('Station', shelf + branch('Rack', aliasControl)),
        verifyChild + '\n' + verifyChild.replace('Shelf', 'Rack').replace('Indicator', 'Beacon')],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\n' + body,
        'Demo/Objects.xml': '<ObjectRepository>' + mapping + '</ObjectRepository>',
        ...(extra ? { 'Demo/Other.xml': '<ObjectRepository>' + extra + '</ObjectRepository>' } : {}),
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      controlCases.push(cases[0]);
    }
    const rack = branch('Rack', branch('Switch')).replace('rackId', 'shelfId');
    const otherRoot = branch('Annex', rack);
    const collision = branch('Station', shelf + rack);
    for (const [mapping, lines, extra] of [
      [tree + otherRoot, [literalPath + namedCheck]],
      [collision, [literalPath + '.WinButton("Switch").Click', literalPath + namedCheck]],
      [collision, ['With Window("Station")', 'With .Window("automationid:=shelfId")',
        namedCheck, 'End With', 'End With']],
      [tree + otherRoot.replace('annexId', 'stationId'), [literalPath + namedCheck]],
      [tree, ['RepositoriesCollection.Add "Other.xml"', literalPath + namedCheck], branch('Station', rack)],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': [loadObjects, ...lines].join('\n'),
        'Demo/Objects.xml': '<ObjectRepository>' + mapping + '</ObjectRepository>',
        ...(extra ? { 'Demo/Other.xml': '<ObjectRepository>' + extra + '</ObjectRepository>' } : {}),
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      literalAncestors.push(cases[0]);
    }
    const namedCollisions = [];
    for (const body of [verifyChild, relative, verifyChild.replace('Indicator', 'automationid:=lamp')]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\n' + body,
        'Demo/Objects.xml': '<ObjectRepository>' + collision + '</ObjectRepository>',
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      namedCollisions.push(cases[0]);
    }
    const pinCases = [];
    const unmapped = objects.replace(/<Description>.*?<\/Description>/, '<Description/>');
    const check = '.WinObject("Indicator").CheckProperty "name", DataTable("Caption")';
    const single = 'With Window("Station")\n' + check + '\nEnd With';
    const pinnedTrees = [];
    const pinned = children => '<Object Name="Station"><Description/><ChildObjects>' +
      children + '</ChildObjects></Object>';
    for (const [mapping, body] of [
      [pinned(indicator), single],
      [pinned(indicator), 'Window("STATION")' + check],
      [pinned(indicator), single.replace('Station', 'Annex')],
      [pinned(shelf), single],
      [pinned(shelf), relative],
      [pinned(indicator) + '<Object Name="STATION"/>', single],
      [pinned(controls), single],
      [pinned(indicator + branch('Shelf', aliasControl)), single],
      [pinned(controls), single.replace('Indicator', 'automationid:=indicatorId')],
      [pinned(indicator).replace('<Description/>',
        '<Description><Property Name="AutomationId"><Value/></Property></Description>'), single],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\n' + body,
        'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      pinnedTrees.push(cases[0]);
    }
    const mixedPins = [];
    for (const [first, second, body] of [
      [pinned(aliasControl), indicator, single],
      [indicator, pinned(aliasControl), 'Window("Station")' + check],
      [pinned(branch('Beacon')), indicator, single],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': [loadObjects, 'RepositoriesCollection.Add "Other.xml"', body].join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${first}</ObjectRepository>`,
        'Demo/Other.xml': `<ObjectRepository>${second}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      mixedPins.push(cases[0]);
    }
    const unusable = [];
    const malformedRoots = [];
    const literalCheck = check.replace('Indicator', 'automationid:=lamp');
    const lateTrees = [];
    const sharedTrees = [];
    async function sharedMapping(root, localTree, sharedTree) {
      files(folder, {
        'Suite/One/Action0/Script.mts': [
          loadObjects,
          root + '.WinButton("automationid:=indicatorId").Click',
          'RunAction "Shared/Inspect"',
        ].join('\n'),
        'Suite/One/Objects.xml': '<ObjectRepository>' + localTree + '</ObjectRepository>',
        'Suite/Shared/Inspect/Script.mts': 'RepositoriesCollection.Add "Tree.xml"\n' +
          root + check.replace('Indicator', 'automationid:=indicatorId'),
        'Suite/Shared/Tree.xml': '<ObjectRepository>' + sharedTree + '</ObjectRepository>',
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      return cases[0];
    }
    const sharedPin = await sharedMapping('Window("Station")', pinned(indicator), pinned(aliasControl));
    const literalCheckpoint = literalPath + check.replace('Indicator', 'automationid:=indicatorId');
    for (const mapping of [
      tree.replace('Name="Shelf"', 'Name="Rack"'),
      tree.replace('Name="Station"', 'Name="Annex"'),
      tree.replace('Name="Indicator"', 'Name="Beacon"'),
      tree.replace('Name="Shelf"', 'Name="SHELF"'),
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': [
          loadObjects,
          'Window("Station").Window("Shelf").WinButton("Indicator").Click',
          'RepositoriesCollection.Add "Tree.xml"',
          literalCheckpoint,
        ].join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${objects}</ObjectRepository>`,
        'Demo/Tree.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      lateTrees.push(cases[0]);
      sharedTrees.push(await sharedMapping(literalPath, tree, mapping));
    }
    const childCases = [];
    const base = 'Window("Station")';
    const first = '.Window("Shelf")';
    const second = '.Window("Rack")';
    const press = '.WinButton("automationid:=lamp").Click';
    const remappedWindows = [];
    const loadExtra = 'RepositoriesCollection.Add "Extra.xml"';
    for (const name of ['Station', 'Shelf', 'Other']) {
      for (const load of [loadExtra, 'RunAction "Import"']) {
        const replacement = branch(name).replace(name.toLowerCase() + 'Id', 'replacementId');
        files(folder, {
          'Demo/Action0/Script.mts': [
            loadObjects, 'With ' + base, 'With ' + first, load,
            literalCheck, base + first + literalCheck, 'End With', literalCheck, 'End With',
          ].join('\n'),
          'Demo/Import/Script.mts': loadExtra,
          'Demo/Objects.xml': '<ObjectRepository>' + objects + '</ObjectRepository>',
          'Demo/Extra.xml': '<ObjectRepository>' + replacement + '</ObjectRepository>',
        });
        const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
        remappedWindows.push({ name, item: cases[0] });
      }
    }
    const siblings = branch('Shelf') + branch('Rack').replace('rackId', 'shelfId');
    const flat = branch('Station') + siblings;
    for (const [mapping, lines] of [
      [branch('Station', siblings), [base + first + press, base + second + literalCheck]],
      [flat, ['With ' + base, first + press, second + literalCheck, 'End With']],
      [flat, ['With ' + base, 'With ' + first, press, 'End With', 'With ' + second,
        literalCheck, 'End With', literalCheck, 'End With']],
      [flat, [base + first + press, base + '.Window("automationid:=shelfId")' + press,
        base + second + '.Window("automationid:=tray")' + literalCheck]],
      [flat, [base + first + press, 'RunAction "Inspect"']],
      [flat, [base + first + press, base + '.Window("SHELF")' + literalCheck]],
      [flat, [base + '.Window("automationid:=west")' + first + press,
        base + '.Window("automationid:=east")' + second + literalCheck]],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': [loadObjects, ...lines].join('\n'),
        'Demo/Inspect/Script.mts': base + second + literalCheck,
        'Demo/Objects.xml': '<ObjectRepository>' + mapping + '</ObjectRepository>',
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      childCases.push(cases[0]);
    }
    const conflictingRoots = [];
    const alias = 'Window("Annex")';
    const literal = 'Window("automationid:=stationId")';
    const namedWith = 'With Window("Station")';
    const duplicateId = branch('Station') + branch('Annex').replace('annexId', 'stationId');
    for (const lines of [
      [outerClick, alias + literalCheck],
      [namedWith, 'With ' + alias, literalCheck, 'End With', 'End With'],
      [namedWith, 'With ' + literal, alias + literalCheck, 'End With', 'End With'],
      [outerClick.replace('Station', 'automationid:=stationId'), outerClick, alias + literalCheck],
      [outerClick, 'With ' + alias, literal + literalCheck, 'End With'],
      [outerClick, 'RunAction "Inspect"'],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': [loadObjects, ...lines].join('\n'),
        'Demo/Inspect/Script.mts': alias + literalCheck,
        'Demo/Objects.xml': `<ObjectRepository>${duplicateId}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      conflictingRoots.push(cases[0]);
    }
    for (const mapping of [
      '<Object Name="Station"/>',
      '<Object Name="Station"><Description/></Object>',
      branch('Station').replace('stationId', 'invalid id'),
      branch('Station').replaceAll('Description', 'Metadata'),
      branch('Station') + branch('Station'),
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\nWindow("Station")' + literalCheck,
        'Demo/Objects.xml': '<ObjectRepository>' + mapping + '</ObjectRepository>',
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      unusable.push(cases[0]);
    }
    for (const mapping of [
      branch('Station').replaceAll('Description', 'Metadata'),
      branch('Station').replace(/<\/?Description>/g, ''),
      branch('Station').replace('<Value>', '<Value RegularExpression="1">'),
      branch('Station').replace('stationId', '<Expression>stationId</Expression>'),
      branch('Station').replace('</Value>', '</Value>extra'),
      branch('Station').replace('</Description>', '</Description><Metadata><Property Name="AutomationId"/></Metadata>'),
    ]) {
      for (const body of [single, 'Window("Station")' + literalCheck]) {
        files(folder, {
          'Demo/Action0/Script.mts': loadObjects + '\n' + body,
          'Demo/Objects.xml': '<ObjectRepository>' + mapping + indicator + '</ObjectRepository>',
        });
        const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
        malformedRoots.push(cases[0]);
      }
    }
    const latePinConflicts = [];
    for (const [mapping, extra] of [
      [objects + '<Object Name="STATION"/>'],
      [pinned(indicator) + pinned(branch('Beacon'))],
      [branch('Annex', branch('Station')) + indicator],
      [objects.replace('stationId', 'invalid id')],
      [objects, branch('Station').replace('stationId', 'otherId')],
    ]) {
      const lines = ['With Window("Station")', loadObjects];
      if (extra) lines.push('RepositoriesCollection.Add "Extra.xml"');
      lines.push('.WinButton("automationid:=apply").Click', check, literalCheck, 'End With');
      files(folder, {
        'Demo/Action0/Script.mts': lines.join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
        ...(extra ? { 'Demo/Extra.xml': `<ObjectRepository>${extra}</ObjectRepository>` } : {}),
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      latePinConflicts.push({ item: cases[0], first: extra ? 4 : 3 });
    }
    const lateOperations = [];
    for (const mapping of [objects, branch('Station', indicator)]) {
      const lines = ['With Window("Station")', loadObjects,
        '.WinButton("automationid:=apply").Click',
        '.WinEdit("automationid:=field").Set DataTable("Caption")', check, literalCheck, 'End With'];
      files(folder, {
        'Demo/Action0/Script.mts': lines.join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      lateOperations.push(cases[0]);
    }
    const reconciledPins = [];
    const apply = '.WinButton("automationid:=apply").Click';
    for (const mapping of [objects, branch('Station', indicator)]) {
      for (const lines of [
        [loadObjects, apply, base + check, 'End With'],
        [loadObjects, apply, 'End With', 'Window("automationid:=stationId")' + check],
        [loadObjects, 'With ' + base, apply, 'End With', check, 'End With'],
        [apply, loadObjects, check, 'End With'],
        [apply, loadObjects, base + check, 'End With'],
        [loadObjects, apply, 'Window("automationid:=otherId")' + check, 'End With'],
      ]) {
        files(folder, {
          'Demo/Action0/Script.mts': ['With ' + base, ...lines].join('\n'),
          'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
        });
        const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
        reconciledPins.push(cases[0]);
      }
    }
    const lateBindings = [];
    for (const lines of [
      ['With Window("Station")', loadObjects, check, 'End With'],
      ['With Window("Station")', loadObjects, 'With .Window("Shelf")', check, 'End With', 'End With'],
      ['With Window("automationid:=stationId")', 'With .Window("Shelf")', loadObjects, check, 'End With', check, 'End With'],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': lines.join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${objects}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      lateBindings.push(cases[0]);
    }
    for (const [mapping, body] of [
      [unmapped, single],
      [unmapped, 'Window("Station")' + check],
      [unmapped, verifyChild],
      [unmapped + '<Object Name="STATION"/>', single],
      [objects + '<Object Name="station"/>', single],
      [objects.replace('stationId', ''), single],
      [objects.replace('<Value>', '<Value RegularExpression="true">'), single],
      [unmapped, single.replace('Indicator', 'Station')],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': loadObjects + '\n' + body,
        'Demo/Objects.xml': `<ObjectRepository>${mapping}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      pinCases.push(cases[0]);
    }
    for (const lines of [
      [loadObjects, outerClick, verifyChild],
      [outerClick, loadObjects, verifyChild],
      [loadObjects, outerClick, 'With Window("STATION")', 'With Window("automationid:=stationId").Window("Shelf")',
        check, 'End With', 'End With'],
      [outerClick, loadObjects, relative],
      [outerClick, loadObjects, namedWith, first + check, 'End With'],
    ]) {
      files(folder, {
        'Demo/Action0/Script.mts': lines.join('\n'),
        'Demo/Objects.xml': `<ObjectRepository>${objects}</ObjectRepository>`,
      });
      const { cases } = await readUft([...folder.files], document.querySelector('#uftData').files[0]);
      mappedOuter.push(cases[0]);
    }
    const alternate = { 'Orchid/AuditPanel/Script.mts': project['Orchid/Action1/Script.mts'] };
    const reviewConflicts = [];
    const inlineMappings = [];
    const pairedMappings = [];
    for (const ext of ['tsr', 'bdb']) {
      const path = 'Layout.' + ext;
      const add = 'RepositoriesCollection.Add "' + path + '"';
      for (const xml of [
        '<?xml version="1.0"?>\n' + repo.replaceAll('><', '>\n<').replace('AutomationId', 'Automation ID'),
        repo.replace('privateLamp', 'differentLamp'),
        repo.replace('<ObjectRepository>', '<ObjectRepository><Object Name="Parent">')
          .replace('</ObjectRepository>', '</Object></ObjectRepository>'),
      ]) {
        files(folder, {
          'Suite/Action0/Script.mts': add + '\n' + sharedAction,
          ['Suite/' + path]: repo,
          ['Suite/' + path + '.xml']: xml,
        });
        const imported = await readUft([...folder.files], document.querySelector('#uftData').files[0],
          {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'alternate' }));
        pairedMappings.push(imported.cases[0]);
      }
      for (const body of [[add, sharedAction], [sharedAction, add]]) {
        files(folder, {
          'Suite/Action0/Script.mts': body.join('\n'),
          ['Suite/' + path]: ext === 'tsr' ? '  \n' + repo : new Uint16Array(
            [...('\ufeff' + repo)].map(c => c.charCodeAt(0))),
        });
        const imported = await readUft([...folder.files], document.querySelector('#uftData').files[0],
          {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'alternate' }));
        if (body[0] === add) inlineMappings.push(imported.cases[0].script);
        else reviewConflicts.push(imported.cases[0]);
      }
    }
    const load = 'RepositoriesCollection.Add "Controls.tsr"';
    const evidenceErrors = [];
    for (const [name, replacement] of [
      ['Controls.tsr.xml', repo],
      ['ActionInfo.xml', '<ActionInfo Name="OtherAction"/>'],
    ]) {
      files(folder, {
        'Suite/Action0/Script.mts': 'RunAction "InspectPanel"',
        'Suite/Action1/ActionInfo.xml': '<ActionInfo Name="InspectPanel"/>',
        'Suite/Action1/Script.mts': load + '\n' + sharedAction,
        'Suite/Controls.tsr.xml': repo.replace('Name="Lamp"', 'Name="Other"'),
      });
      const selected = [...folder.files];
      const changed = selected.find(file => file.name === name);
      try {
        await readUft(selected, document.querySelector('#uftData').files[0], {}, '', site => {
          changed.arrayBuffer = () => new Blob([replacement]).arrayBuffer();
          return { site, confirmed: true, controlType: 'Button', automationId: 'lightSwitch' };
        });
      } catch (error) {
        evidenceErrors.push(error.message);
      }
    }
    const multipleValues = repo.replace('</ObjectRepository>',
      '<Object Name="Other"><Description><Property Name="AutomationId">' +
      '<Value>firstChoice</Value><Value>secondChoice</Value></Property></Description></Object></ObjectRepository>');
    for (const xml of [
      multipleValues,
      multipleValues.replace('<Value>firstChoice</Value><Value>secondChoice</Value>',
        '<Value>sec<![CDATA[ond]]>Choice</Value>'),
    ]) {
      files(folder, {
        'Suite/Action0/Script.mts': load + '\n' + sharedAction.replace('Lamp', 'Alternate'),
        'Suite/Controls.tsr.xml': xml,
      });
      const conflict = await readUft([...folder.files], document.querySelector('#uftData').files[0],
        {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'secondChoice' }));
      reviewConflicts.push(conflict.cases[0]);
    }
    for (const lines of [
      [load, sharedAction.replace('Lamp', 'Alternate')],
      [sharedAction, load],
    ]) {
      files(folder, {
        'Suite/Action0/Script.mts': lines.join('\n'),
        'Suite/Controls.tsr.xml': repo,
      });
      const imported = await readUft([...folder.files], document.querySelector('#uftData').files[0],
        {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'privateLamp' }));
      reviewConflicts.push(imported.cases[0]);
    }
    const review = document.querySelector('#uftReviewControls');
    const { saveQueue } = await import('/migration-cases.js');
    files(folder, { 'Suite/Action0/Script.mts': sharedAction + '\n' + sharedAction.replace('"name"', '"text"') });
    const twoChecks = saveQueue((await readUft([...folder.files], document.querySelector('#uftData').files[0],
      {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'lightSwitch' }))).cases);
    files(folder, { 'Suite/Action0/Script.mts': sharedAction });
    const reviewedQueue = saveQueue((await readUft([...folder.files], document.querySelector('#uftData').files[0],
      {}, '', site => ({ site, confirmed: true, controlType: 'Button', automationId: 'lightSwitch' }))).cases);
    mountMigration({
      esc: s => s, apply: () => {}, existing: () => '', builderTarget: () => 'desktop',
      catalog: () => [{ kind: 'windows', target: 'desktop' }],
      api: async (path, input) => {
        if (path !== 'intelligence' || input.action !== 'report' || input.target !== 'desktop')
          throw Error('Unexpected discovery request');
        return { ...discovery, scan: { ...discovery.scan, screens: [{
          ...discovery.scan.screens[0], controls: discovery.scan.screens[0].controls.slice(-1),
        }] } };
      },
    });
    review.checked = true;
    const dialogs = [];
    const reviewCounts = [];
    window.prompt = message => { dialogs.push(message); return 'lightSwitch'; };
    window.confirm = message => { dialogs.push(message); return true; };
    for (let i = 0; i < 2; i++) {
      files(folder, { 'Suite/Action0/Script.mts': sharedAction });
      await folder.onchange({ target: folder });
      reviewCounts.push(document.querySelector('#migrationCounts').textContent);
    }
    return {
      reviewCounts, evidenceErrors, xmlQueue: saveQueue(shared.cases),
      reviewedQueue, twoChecks, reviewConflicts, inlineMappings, pairedMappings, dialogs, checked: review.checked,
      controlCases,
      childCases,
      lateTrees,
      sharedTrees,
      sharedPin,
      remappedWindows,
      conflictingRoots,
      repositoryCases,
      operationChecks,
      unusable,
      malformedRoots,
      treeCases,
      literalAncestors,
      namedCollisions,
      latePinConflicts,
      reconciledPins,
      lateBindings,
      lateOperations,
      pinCases,
      pinnedTrees,
      mixedPins,
      mappedOuter,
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
  assert.deepEqual(result.evidenceErrors, Array(2).fill(
    'Source evidence changed during control review. Select the folder again.'));
  assert.equal(result.checked, false);
  const reopen = (target, queue = result.reviewedQueue) => target.evaluate(async saved => {
    const { restoreQueue } = await import('/migration-cases.js');
    return (await restoreQueue(new File([saved], 'queue.json')))[0].script;
  }, queue);
  await page.reload();
  assert.equal(await reopen(page), 'exact-name @id:lightSwitch = Lit');
  const [reviewed] = JSON.parse(result.reviewedQueue).cases;
  const steps = reviewed.sourceMap.split('\n').at(-1);
  const stripped = {
    source: reviewed.source.replace(/ · reviewed controls$/, ''), title: 'UFT Windows workflow',
    steps, sourceMap: steps, script: reviewed.script, expected: reviewed.expected, migrationGap: '',
  };
  await assert.rejects(reopen(page, JSON.stringify({
    format: 'qa-buddy-migration-1', cases: [stripped],
  })), /source map/);
  const legacy = JSON.stringify({ format: 'qa-buddy-migration-1', cases: [stripped] });
  const unmarked = legacy.replaceAll('#review', '');
  await assert.rejects(reopen(page, unmarked), /source map/);
  await assert.rejects(reopen(page, unmarked.replaceAll(' = Lit', ' = Dim')), /source map/);
  // Removing the final marker produces an unsigned workflow.
  const legacyStep = 'exact-name @id:lightSwitch = Lit';
  const legacyMap = 'Action0/Script.mts:1 ' + legacyStep;
  const portable = JSON.stringify({ format: 'qa-buddy-migration-1', cases: [{
    source: 'Action0/Script.mts · row 1', title: 'UFT Windows workflow',
    steps: legacyMap, sourceMap: legacyMap, script: legacyStep, expected: legacyStep, migrationGap: '',
  }] });
  assert.equal(portable, unmarked.replaceAll('Script.mts:L1 ', 'Script.mts:1 '));
  for (const data of [portable, portable.replaceAll(' = Lit', ' = Dim'),
    portable.replaceAll('lightSwitch', 'independentSwitch')]) {
    await assert.rejects(reopen(page, data), /source map/);
    const forged = JSON.parse(data);
    forged.cases[0].uftProof = reviewed.uftProof;
    await assert.rejects(reopen(page, JSON.stringify(forged)), /source map/);
  }
  await assert.rejects(reopen(page, legacy.replaceAll('Action0/', 'Moved/Action0/')), /source map/);
  await assert.rejects(reopen(page, unmarked.replaceAll('Action0/', 'Moved/Action0/')), /source map/);
  await assert.rejects(reopen(page, portable.replace('Action0/', 'Moved/Action0/')), /source map/);
  await assert.rejects(page.evaluate(async saved => {
    const { restoreQueue } = await import('/migration-cases.js');
    return restoreQueue(new File([saved], 'queue.json'), () => false);
  }, portable), /source map/);
  // The folder picker strips the selected directory. Another project can
  // therefore have exactly the same workflow location in this profile.
  const independentQueue = portable.replaceAll('lightSwitch', 'independentSwitch');
  const [both] = JSON.parse(result.twoChecks).cases;
  assert.equal(both.expected.split('\n').length, 2);
  const retained = both.sourceMap.split('\n')[1].replace('#review:L', ':');
  const shortened = JSON.stringify({ format: 'qa-buddy-migration-1', cases: [{
    ...stripped, steps: retained, sourceMap: retained, script: both.expected.split('\n')[0],
    expected: both.expected.split('\n')[0],
  }] });
  assert.equal(shortened, portable);
  const pickerResult = await page.evaluate(async ([changed, dropped, original, signed]) => {
    const { mountMigration } = await import('/migration.js');
    mountMigration({ esc: s => s, apply: () => {}, existing: () => '' });
    const picker = document.querySelector('#migrationFiles');
    const prompts = [];
    const load = async (raw, answer) => {
      window.confirm = message => { prompts.push(message); return answer; };
      const transfer = new DataTransfer();
      transfer.items.add(new File([raw], 'workflow.json'));
      picker.files = transfer.files;
      await picker.onchange({ target: picker });
      return {
        count: document.querySelectorAll('#caseList .case-row').length,
        notice: document.querySelector('#migrationNotice').textContent,
      };
    };
    return {
      first: await load(changed, false), dropped: await load(dropped, false),
      second: await load(original, true), signed: await load(signed, false), prompts,
    };
  }, [independentQueue, shortened, portable, result.twoChecks]);
  assert.equal(pickerResult.first.count, 0);
  assert.match(pickerResult.first.notice, /source map/);
  assert.equal(pickerResult.second.count, 1);
  assert.equal(pickerResult.dropped.count, 0);
  assert.match(pickerResult.dropped.notice, /source map/);
  assert.equal(pickerResult.signed.count, 1 + JSON.parse(result.twoChecks).cases.length);
  assert.equal(pickerResult.prompts.length, 3);
  assert.ok(pickerResult.prompts[2].includes(legacyMap));
  assert.match(pickerResult.prompts[0], /Unsigned UFT workflow/);
  assert.ok(pickerResult.prompts[0].includes(JSON.parse(independentQueue).cases[0].sourceMap));
  assert.ok(pickerResult.prompts[1].includes(legacyMap));
  const confirmUnsigned = (saved, expectedMap = legacyMap) => page.evaluate(async ([raw, map]) => {
    const { restoreQueue } = await import('/migration-cases.js');
    let confirmations = 0;
    const cases = await restoreQueue(new File([raw], 'legacy.json'), (source, trace) => {
      confirmations++;
      return source === 'Action0/Script.mts · row 1' && trace === map;
    });
    return { cases, confirmations };
  }, [saved, expectedMap]);
  const independentMap = legacyMap.replace('lightSwitch', 'independentSwitch');
  const independentResult = { cases: JSON.parse(independentQueue).cases, confirmations: 1 };
  await assert.rejects(confirmUnsigned(independentQueue), /source map/);
  assert.deepEqual(await confirmUnsigned(independentQueue, independentMap), independentResult);
  assert.deepEqual(await confirmUnsigned(portable), { cases: JSON.parse(portable).cases, confirmations: 1 });
  await page.reload();
  await page.evaluate(() => {
    if (!window.indexedDB) throw Error('Expected IndexedDB');
    Object.defineProperty(window, 'crypto', { configurable: true, value: undefined });
  });
  await assert.rejects(reopen(page, independentQueue), /source map/);
  assert.deepEqual(await confirmUnsigned(independentQueue, independentMap), independentResult);
  await assert.rejects(confirmUnsigned(legacy), /source map/);
  await assert.rejects(reopen(page), /source map/);
  await page.reload();
  await assert.rejects(reopen(page, result.xmlQueue), /source map/);
  const separateProfile = await browser.newPage();
  await separateProfile.goto(page.url());
  await assert.rejects(reopen(separateProfile, portable), /source map/);
  const approved = await separateProfile.evaluate(async saved => {
    const { restoreQueue } = await import('/migration-cases.js');
    const original = JSON.parse(saved).cases;
    return restoreQueue(new File([saved], 'queue.json'), (source, trace) =>
      original.some(item => item.source === source && item.sourceMap === trace));
  }, result.xmlQueue);
  assert.deepEqual(approved, JSON.parse(result.xmlQueue).cases);
  await assert.rejects(reopen(separateProfile), /source map/);
  await separateProfile.close();
  assert.equal(result.dialogs.length, 2);
  assert.match(result.dialogs[0], /lightSwitch/);
  assert.match(result.reviewCounts[0], /^1 Ready/);
  assert.match(result.reviewCounts[1], /^1 Ready/);
  assert.match(result.dialogs[0], /Suite\/Action0\/Script.mts:1/);
  assert.doesNotMatch(result.dialogs.join(''), /Lamp|DataTable/);
  assert.match(result.dialogs[1], /lightSwitch/);
  assert.deepEqual(result.inlineMappings, ['exact-name @id:privateLamp = Lit', 'exact-name @id:privateLamp = Lit']);
  assert.equal(result.pairedMappings.length, 6);
  for (const offset of [0, 3]) {
    const [equivalent, changed, moved] = result.pairedMappings.slice(offset, offset + 3);
    assert.equal(equivalent.script, 'exact-name @id:privateLamp = Lit');
    assert.equal(equivalent.expected, equivalent.script);
    for (const item of [changed, moved]) {
      assert.equal(item.script, '');
      assert.match(item.migrationGap, /Unsupported repository/);
    }
  }
  for (const item of result.reviewConflicts) {
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /conflicts with repository/);
  }
  assert.equal(result.scoped[0].script, '');
  assert.match(result.scoped[0].migrationGap, /Missing, ambiguous or sensitive control/);
  assert.equal(result.scoped[1].script, 'exact-name @id:lamp = Lit');
  assert.equal(result.scoped[2].script, 'exact-name @id:privateLamp = Lit');
  assert.equal(result.repositoryCases[0].script, 'exact-name @scope:stationId/shelfId/indicatorId = Lit');
  for (const offset of [0, 3]) {
    const [name, text, protectedName] = result.operationChecks.slice(offset, offset + 3);
    assert.equal(name.script, 'exact-name @id:DonkeyBadge = Lit');
    assert.equal(name.expected, name.script);
    assert.ok(name.sourceMap.includes('Script.mts:3 ' + name.script));
    for (const blocked of [text, protectedName]) {
      assert.equal(blocked.script, '');
      assert.match(blocked.migrationGap, /Script.mts:3 .*sensitive control/);
      assert.doesNotMatch(blocked.migrationGap, /Unsupported repository/);
      assert.doesNotMatch(blocked.sourceMap, /DonkeyBadge|PasswordBox/);
    }
  }
  for (const item of result.unusable) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
    assert.match(item.migrationGap, /Script.mts:1 .*Unsupported repository/);
  }
  for (const [i, item] of result.malformedRoots.entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
    assert.match(item.migrationGap, new RegExp('Script.mts:' + (i % 2 ? 2 : 3) + ' .*ambiguous mapping'));
  }
  for (const item of result.treeCases.slice(0, 3)) {
    assert.equal(item.script, result.repositoryCases[0].script);
    assert.equal(item.expected, item.script);
  }
  assert.match(result.treeCases[1].sourceMap, /Script.mts:4 exact-name @scope:/);
  for (const item of result.treeCases.slice(3)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.migrationGap, /ambiguous (nested )?mapping/);
    assert.doesNotMatch(item.sourceMap, /indicatorId/);
  }
  for (const [index, item] of result.namedCollisions.entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@scope:|@id:/);
    const line = index === 1 ? 4 : 2;
    assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*ambiguous nested mapping.*Map each window'));
  }
  for (const [i, item] of result.controlCases.slice(0, -1).entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    const line = [2, 4, 2, 2, 2, 3, 3, 3][i];
    assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*Map each window and control'));
    assert.match(item.migrationGap, /Unreachable final exact checkpoint/);
    if (i !== 7) assert.doesNotMatch(item.sourceMap, /@scope:|@id:/);
  }
  assert.equal(result.controlCases.at(-1).script,
    'exact-name @scope:stationId/shelfId/indicatorId = Lit | exact-name @scope:stationId/rackId/indicatorId = Lit');
  assert.equal(result.literalAncestors[0].script, result.repositoryCases[0].script);
  for (const [index, item] of result.literalAncestors.slice(1).entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@scope:|@id:/);
    for (const line of [[2, 3], [4], [2], [3]][index]) {
      assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*ambiguous nested mapping.*Map each window'));
    }
  }
  assert.match(result.treeCases[4].migrationGap, /Script.mts:4 /);
  for (const { item, first } of result.latePinConflicts) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
    for (const line of [first, first + 1, first + 2])
      assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*ambiguous mapping.*Map each window'));
    assert.match(item.migrationGap, /Unreachable final exact checkpoint/);
  }
  const lateCheck = 'exact-name @scope:stationId/indicatorId = Lit';
  for (const [index, item] of result.reconciledPins.entries()) {
    const variant = index % 6;
    if (variant < 3) {
      assert.equal(item.script, 'click @scope:stationId/apply | ' + lateCheck, item.migrationGap);
      assert.equal(item.expected, lateCheck);
      assert.doesNotMatch(item.sourceMap, /@id:/);
    } else if (variant < 5) {
      assert.equal(item.script, '');
      assert.match(item.migrationGap, /Script.mts:2 .*Load a unique root AutomationId/);
      assert.doesNotMatch(item.migrationGap, /Different window root/);
      assert.ok(item.sourceMap.includes('Script.mts:4 ' + lateCheck));
      assert.equal(item.expected, lateCheck);
    } else {
      assert.equal(item.script, '');
      assert.equal(item.expected, '');
      assert.match(item.migrationGap, /Script.mts:4 .*Different window root/);
    }
  }
  assert.equal(result.lateBindings[0].script, lateCheck);
  assert.equal(result.lateBindings[0].expected, lateCheck);
  for (const item of result.lateOperations) {
    const steps = ['click @scope:stationId/apply', 'fill @scope:stationId/field = Lit',
      lateCheck, 'exact-name @scope:stationId/lamp = Lit'];
    assert.equal(item.script, steps.join(' | '));
    assert.equal(item.expected, steps.slice(2).join('\n'));
    for (const [index, step] of steps.entries())
      assert.ok(item.sourceMap.includes('Script.mts:' + (index + 3) + ' ' + step));
    assert.doesNotMatch(item.sourceMap, /@id:/);
  }
  for (const item of result.lateBindings.slice(1)) {
    assert.equal(item.script, '');
    assert.match(item.migrationGap, /Script.mts:4 .*ambiguous nested mapping/);
    assert.doesNotMatch(item.sourceMap, /shelfId/);
  }
  assert.equal(result.lateBindings[1].expected, '');
  assert.match(result.lateBindings[2].sourceMap, /Script.mts:6 exact-name @scope:stationId\/indicatorId = Lit/);
  for (const [i, item] of result.pinCases.slice(0, 2).entries()) {
    assert.equal(item.script, 'exact-name @id:indicatorId = Lit');
    assert.ok(item.sourceMap.includes('Script.mts:' + (3 - i) + ' ' + item.script));
  }
  for (const item of result.pinCases.slice(2)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
  }
  assert.match(result.pinCases[2].migrationGap, /ambiguous nested mapping/);
  for (const item of result.pinCases.slice(3, 7)) assert.match(item.migrationGap, /ambiguous mapping/);
  assert.match(result.pinCases[7].migrationGap, /ambiguous or sensitive control/);
  for (const [i, item] of result.pinnedTrees.slice(0, 2).entries()) {
    assert.equal(item.script, 'exact-name @id:indicatorId = Lit');
    assert.equal(item.expected, item.script);
    assert.ok(item.sourceMap.includes('Script.mts:' + (3 - i) + ' ' + item.script));
  }
  for (const item of result.pinnedTrees.slice(2)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.migrationGap, /ambiguous/);
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
  }
  for (const [i, item] of result.mixedPins.slice(0, 2).entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.migrationGap, new RegExp('Script.mts:' + (4 - i) + ' .*ambiguous or sensitive control'));
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
  }
  assert.equal(result.mixedPins[2].script, 'exact-name @id:indicatorId = Lit');
  assert.equal(result.mixedPins[2].expected, result.mixedPins[2].script);
  for (const { name, item } of result.remappedWindows) {
    const inner = 'exact-name @scope:stationId/shelfId/lamp = Lit';
    const outer = 'exact-name @scope:stationId/lamp = Lit';
    if (name === 'Other') {
      assert.equal(item.script, [inner, inner, outer].join(' | '), item.migrationGap);
      continue;
    }
    assert.equal(item.script, '');
    for (const line of [5, 6]) {
      assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*ambiguous nested mapping'));
    }
    assert.doesNotMatch(item.sourceMap, /shelfId|replacementId/);
    assert.equal(item.expected, name === 'Shelf' ? outer : '');
    if (name === 'Shelf') assert.ok(item.sourceMap.includes('Script.mts:8 ' + outer));
    else assert.match(item.migrationGap, /Script.mts:8 .*ambiguous mapping/);
  }
  for (const item of result.lateTrees.slice(0, 3)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.sourceMap, /Script.mts:2 click @scope:stationId\/shelfId\/indicatorId/);
    assert.doesNotMatch(item.sourceMap, /exact-name/);
    assert.match(item.migrationGap, /Script.mts:4 .*ambiguous nested mapping.*Map each window/);
  }
  assert.equal(result.lateTrees[3].script,
    'click @scope:stationId/shelfId/indicatorId | exact-name @scope:stationId/shelfId/indicatorId = Lit');
  for (const item of result.sharedTrees.slice(0, 3)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.sourceMap, /Action0\/Script.mts:2 click @scope:stationId\/shelfId\/indicatorId/);
    assert.doesNotMatch(item.sourceMap, /exact-name/);
    assert.match(item.migrationGap, /Inspect\/Script.mts:2 .*ambiguous nested mapping.*Map each window/);
  }
  assert.equal(result.sharedTrees[3].script, result.lateTrees[3].script);
  assert.equal(result.sharedPin.script, '');
  assert.match(result.sharedPin.sourceMap, /Action0\/Script.mts:2 click @id:indicatorId/);
  assert.match(result.sharedPin.migrationGap, /Inspect\/Script.mts:2 .*ambiguous or sensitive control/);
  for (const [index, item] of result.childCases.slice(0, 5).entries()) {
    const source = ['Action0/Script.mts:3', 'Action0/Script.mts:4', 'Action0/Script.mts:6',
      'Action0/Script.mts:4', 'Inspect/Script.mts:1'][index];
    assert.equal(item.script, '');
    assert.ok(item.migrationGap.includes(source + ' — Conflicting child window names. Map each window'));
    assert.doesNotMatch(item.migrationGap, /outside With|Unmatched|Missing End With|Shelf|Rack/i);
    assert.doesNotMatch(item.sourceMap, /exact-name @scope:stationId\/shelfId/);
    assert.equal(item.expected, index === 2 ? 'exact-name @scope:stationId/lamp = Lit' : '');
  }
  assert.match(result.childCases[2].sourceMap, /Script.mts:9 exact-name/);
  assert.equal(result.childCases[5].script,
    'click @scope:stationId/shelfId/lamp | exact-name @scope:stationId/shelfId/lamp = Lit');
  assert.equal(result.childCases[6].script,
    'click @scope:stationId/west/shelfId/lamp | exact-name @scope:stationId/east/shelfId/lamp = Lit');
  for (const [index, item] of result.conflictingRoots.entries()) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /exact-name/);
    const source = ['Action0/Script.mts:3', 'Action0/Script.mts:3', 'Action0/Script.mts:4',
      'Action0/Script.mts:4', 'Action0/Script.mts:4', 'Inspect/Script.mts:1'][index];
    assert.ok(item.migrationGap.includes(source + ' — Different window root'), item.migrationGap);
  }
  assert.equal(result.mappedOuter[0].script, 'click @scope:stationId/apply | exact-name @scope:stationId/shelfId/indicatorId = Lit');
  assert.equal(result.mappedOuter[1].script, '');
  assert.match(result.mappedOuter[1].migrationGap, /Different window root/);
  for (const [index, line] of [[1, 3], [3, 5], [4, 4]]) {
    const item = result.mappedOuter[index];
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.match(item.sourceMap, /Script.mts:1 click @id:apply/);
    assert.doesNotMatch(item.sourceMap, /exact-name|@scope:/);
    assert.match(item.migrationGap, /Script.mts:1 .*Load a unique root AutomationId/);
    assert.match(item.migrationGap, new RegExp('Script.mts:' + line + ' .*Different window root.*Map each window'));
    assert.match(item.migrationGap, /Unreachable final exact checkpoint/);
    assert.doesNotMatch(item.migrationGap, /outside With|Unmatched|Missing End With/);
  }
  assert.equal(result.mappedOuter[2].script, result.mappedOuter[0].script);
  assert.match(result.mappedOuter[2].sourceMap, /Script.mts:5 exact-name @scope:stationId\/shelfId\/indicatorId = Lit/);
  for (const item of result.repositoryCases.slice(1)) {
    assert.equal(item.script, '');
    assert.equal(item.expected, '');
    assert.doesNotMatch(item.sourceMap, /@id:|@scope:/);
    assert.match(item.migrationGap, /Script.mts:2 .*ambiguous nested mapping/);
  }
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
