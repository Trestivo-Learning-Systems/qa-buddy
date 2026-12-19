import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonLineAgent, openSession } from './engine.mjs';
import { windowsAction, validStep } from './step-syntax.mjs';

function helper(t, reply, options = { kind: 'windows', backend: 'uia2' }) {
  const code = `
    const lines = require('node:readline').createInterface({input: process.stdin});
    lines.on('line', (line) => {
      const {op, requestId} = JSON.parse(line);
      const message = {op, requestId, ok:true, cleanup: 'closed'};
      const send = (value) => console.log(JSON.stringify(value));
      if (op === 'close') return send(message);
      ${reply}
    });
  `;
  const agent = new JsonLineAgent(process.execPath, ['-e', code], options);
  t.after(() => agent.child.kill());
  return agent;
}

test('blank lines, UTF-8 fragments, stderr and ordinary command errors preserve alignment', async (t) => {
  const agent = helper(
    t,
    String.raw`
    console.error('A diagnostic is not a response');
    process.stdout.write(' \r\n\n');
    const bytes = Buffer.from(JSON.stringify({...message, ok: requestId !== 1, error: 'Missing ID', text:'✓'}) + '\r\n');
    const cut = bytes.indexOf(0xe2) + 1;
    process.stdout.write(bytes.subarray(0,cut));
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 15);
  `,
  );
  await assert.rejects(agent.call({ op: 'click' }), /Missing ID.*uia2.*click #1/);
  assert.equal((await agent.call({ op: 'readiness' })).text, '✓');
  assert.equal((await agent.close()).requestId, 3);
});

for (const [name, reply, expected] of [
  ['client chatter', 'console.log("A PRIVATE diagnostic"); send(message)', /invalid JSON/],
  ['malformed JSON', 'console.log("{PRIVATE")', /invalid JSON/],
  ['incomplete result', 'send(message)', /Incomplete/],
  ['wrong sequence', 'send({...message, requestId: requestId-1})', /Mismatched/],
  ['wrong operation', 'send({...message, op:"click"})', /Mismatched/],
  ['invalid shape', 'send({...message, ok:"true"})', /Invalid response/],
  ['crash', 'console.error("PRIVATE");process.exit(7)', /exited/],
]) {
  test(name + ' poisons queued and future replies without leaking payloads', async (t) => {
    const agent = helper(t, reply);
    const failures = await Promise.allSettled([agent.call({ op: 'snapshot' }), agent.call({ op: 'click' })]);
    for (const { reason } of failures) {
      assert.match(reason.message, expected);
      assert.match(reason.message, /uia2.*snapshot #1.*cleanup unverified/);
      assert.doesNotMatch(reason.message, /PRIVATE/);
    }
    await assert.rejects(agent.call({ op: 'readiness' }), expected);
  });
}
test('a timed out response cannot satisfy another request, fresh sessions can retry', async (t) => {
  const slow = helper(t, 'setTimeout(() => send(message), 2000)', { kind: 'windows', timeout: 150 });
  await assert.rejects(slow.call({ op: 'launch' }), /timed out.*launch #1/);
  await assert.rejects(slow.call({ op: 'click' }), /timed out.*launch #1/);
  const retry = helper(t, 'send(message)');
  await retry.call({ op: 'readiness' });
  await retry.close();
});
test('Windows identity replies require one window, the requested backend and a boolean match', async (t) => {
  for (const change of [
    { matched: 'yes' },
    { windowToken: '' },
    { candidates: 2 },
    { backend: 'uia3' },
    { identityReason: 'expired' },
    { identityReason: 'PRIVATE' },
  ]) {
    const reply = { backend: 'uia2', candidates: 1, matched: true, windowToken: '2', ...change };
    const agent = helper(t, 'send({...message,...' + JSON.stringify(reply) + '})');
    await assert.rejects(agent.call({ op: 'identity', marker: 'private' }), /Incomplete Windows response/);
  }
});

test('Windows shortcut and submit need a target and a distinct result argument', () => {
  for (const step of [
    'shortcut F1 -> Orders',
    'shortcut F12 -> @id:Panel',
    'submit Search -> Results',
    'activate-fill Search = QA123',
  ]) {
    assert(validStep(step, { kind: 'windows' }));
    for (const kind of ['web', 'macos', 'electron']) assert(!validStep(step, { kind }));
  }
  for (const step of [
    'shortcut F0 -> X',
    'shortcut F13 -> X',
    'shortcut Ctrl+F -> X',
    'shortcut F2',
    'shortcut F8 -> ',
    'shortcut F2 -> @id:',
    'submit @id:X',
    'submit Open -> A -> B',
    'activate-fill Password = value',
    'activate-fill @id: = 0',
    'activate-fill Search = a|b',
  ]) {
    assert(!validStep(step, { kind: 'windows' }), step);
  }
  assert.deepEqual(windowsAction('activate-fill Search = a = b'), {
    op: 'activate-fill',
    name: 'Search',
    value: 'a = b',
  });
});

test('scoped paths cannot fall back to matching visible labels on ordinary Windows commands', async (t) => {
  const label = '@scope:desk/ledger/action';
  for (const step of [
    'activate-fill ' + label + ' = 12',
    'submit ' + label + ' -> Done',
    'submit Apply -> ' + label,
    'shortcut F4 -> ' + label,
    'available ' + label,
    'choose Apply / ' + label,
  ]) {
    assert.equal(windowsAction(step), undefined, step);
    assert.equal(validStep(step), false, step);
    assert.equal(validStep(step, { kind: 'windows' }), false, step);
  }
  assert.equal(windowsAction('activate-fill Note = ' + label).value, label);

  // A legacy agent would accept the identical label on an unrelated control.
  const agent = helper(t, `
    const {name, expected} = JSON.parse(line);
    const visible = '${label}';
    send({...message, backend:'uia2', candidates:1, matched:name === visible || expected === visible});
  `);
  for (const op of ['activate-fill', 'submit', 'click', 'fill', 'lookup', 'taskClick', 'taskFill', 'navigate'])
    await assert.rejects(agent.call({ op, name: label, value: '12', expected: 'Done' }), /Unsupported scoped/);
  for (const op of ['submit', 'shortcut', 'exploreShortcut'])
    await assert.rejects(agent.call({ op, name: 'F4', expected: label }), /Unsupported scoped/);
});

test('Windows activation failures expose a fixed owner diagnostic and discard provider details', async (t) => {
  const agent = helper(
    t,
    'send({...message,ok:false,identityReason:"intermediateHidden",error:"PRIVATE field"})',
  );
  await assert.rejects(
    agent.call({ op: 'submit' }),
    (error) =>
      error.identityReason === 'intermediateHidden' &&
      /intermediate owner is hidden/.test(error.message) &&
      !error.message.includes('PRIVATE'),
  );
});

test('a refused submission reports only the destination category and never resends', async (t) => {
  for (const status of ['observed', 'notObserved', 'unknown']) {
    const agent = helper(
      t,
      'send({...message,ok:false,identityReason:"intermediateHidden",destinationStatus:' +
        JSON.stringify(status) +
        ',error:"PRIVATE results and fields"})',
    );
    await assert.rejects(
      agent.call({ op: 'submit', name: 'PRIVATE' }),
      (error) =>
        error.destinationStatus === status &&
        error.identityReason === 'intermediateHidden' &&
        !error.message.includes('PRIVATE') &&
        /submit #1/.test(error.message),
    );
    assert.equal(agent.sequence, 1);
    assert.equal(agent.lastSuccess, undefined);
  }
});

test('an unproven intermediate link reports only the failed link and no observation', async (t) => {
  for (const [identityReason, diagnostic] of [
    ['intermediateOwnerAbsent', /no Windows owner/],
    ['intermediateOwnerDifferent', /different window/],
  ]) {
    const body = { ok: false, identityReason, destinationStatus: 'unknown', error: 'PRIVATE' };
    const agent = helper(t, 'send({...message,...' + JSON.stringify(body) + '})');
    await assert.rejects(
      agent.call({ op: 'submit' }),
      (error) =>
        error.identityReason === identityReason &&
        error.destinationStatus === 'unknown' &&
        diagnostic.test(error.message) &&
        !error.message.includes('PRIVATE'),
    );
    assert.equal(agent.sequence, 1);
    assert.equal(agent.lastSuccess, undefined);
  }
});

test('Windows transitions reject an unverified result and malformed lookup metadata', async (t) => {
  for (const op of ['shortcut', 'submit', 'lookup', 'exactName', 'exactButtonText', 'exactTabSelection', 'contains']) {
    const agent = helper(t, 'send({...message,backend:"uia2",candidates:1,detail:{patterns:["Invoke"]}})');
    await assert.rejects(agent.call({ op }), /Incomplete Windows response/);
  }
});

test('Windows rejects ambiguous, invalid and unapproved window selections', async (t) => {
  for (const choices of [
    [],
    [
      { number: 1, active: true },
      { number: 1, active: false },
    ],
    [
      { number: 1, active: true },
      { number: 2, active: true },
    ],
    [{ number: 2, active: 'yes' }],
  ]) {
    const agent = helper(
      t,
      'send({...message,backend:"uia2",candidates:' +
        choices.length +
        ',choices:' +
        JSON.stringify(choices) +
        '})',
    );
    await assert.rejects(agent.call({ op: 'windows' }), /Incomplete Windows response/);
  }
  const agent = helper(
    t,
    'send({...message,backend:"uia2",candidates:2,selected:true,matched:true,windowToken:"2"})',
  );
  await assert.rejects(agent.call({ op: 'identity' }), /Incomplete Windows response/);
});

test('macOS keeps its untagged protocol', async (t) => {
  const mac = helper(t, 'send({ok: requestId == null})', { kind: 'macos' });
  await mac.call({ op: 'readiness' });
  await mac.close();
});

test('pinned Windows navigation requires a bounded index and valid fingerprint', async (t) => {
  const reply = {
    backend: 'uia2', pending: false, text: 'Home', controls: [], windowIdentity: 'a'.repeat(64),
    windowToken: '1', partial: true, coverageReasons: ['opaqueRegion'], navigationStamp: 'b'.repeat(64),
    navigation: [{ role: 'button', name: 'Menu', automationId: '', enabled: true, selector: 'Menu' }],
  };
  const inspect = change => helper(t, 'send({...message,...' + JSON.stringify({ ...reply, ...change }) + '})')
    .call({ op: 'inspect' });
  assert.deepEqual((await inspect({})).navigation, reply.navigation);
  for (const change of [{ navigationStamp: null }, { navigation: [null] },
    { navigation: Array(513).fill(reply.navigation[0]) }]) {
    await assert.rejects(inspect(change), /Incomplete Windows response/);
  }
});

test('explorer shortcut requires two destination scans on the approved Windows backend', async t => {
  const reply = {backend:'uia2', candidates:1, matched:true, scans:2};
  for (const change of [{scans:1},{matched:false},{candidates:2},{backend:'uia3'}]) {
    const agent=helper(t,'send({...message,...'+JSON.stringify({...reply,...change})+'})');
    await assert.rejects(agent.call({op:'exploreShortcut'}),/Incomplete Windows response/);
  }
  const agent=helper(t,'send({...message,...'+JSON.stringify(reply)+'})');
  assert.equal((await agent.call({op:'exploreShortcut'})).matched,true);
});

test('stamped navigation tracks only the latest verified owned window for identity checks', async (t) => {
  const agent = helper(t, `
    send({...message,backend:'uia2',candidates:2,selected:true,matched:true,
      windowToken: requestId === 3 || requestId === 4 ? '3' : '2'});
  `);
  for (const token of ['2', '3']) {
    await agent.call({ op: 'navigate', expected: 'a'.repeat(64) });
    assert.equal((await agent.call({ op: 'identity', pinned: true })).windowToken, token);
  }
  await assert.rejects(agent.call({ op: 'identity' }), /Incomplete Windows response/);
  for (const change of [{ candidates: 3 }, { windowToken: '' }]) {
    const invalid = helper(t, `send({...message,backend:'uia2',candidates:2,selected:true,windowToken:'2',...${JSON.stringify(change)}})`);
    await assert.rejects(invalid.call({ op: 'navigate' }), /Incomplete Windows response/);
  }
});

test('WinForms checkpoints require a Windows AutomationId and a verified window', async (t) => {
  for (const [step, op] of [
    ['exact-button-text', 'exactButtonText'],
    ['exact-tab-selection', 'exactTabSelection'],
  ]) {
    const check = step + ' @id:target = Blue sky';
    assert.ok(validStep(check, { kind: 'windows' }));
    assert.ok(!validStep(check, { kind: 'web' }));
    assert.ok(!validStep(step + ' target = Blue sky', { kind: 'windows' }));
    const agent = helper(t, 'send({...message,backend:"uia2",candidates:2,matched:true})');
    await assert.rejects(agent.call({ op }), /Incomplete Windows response/);
  }
});

for (const backend of ['uia2', 'uia3']) {
  test(backend + ' keeps WinForms failures distinct from verified mismatches', async (t) => {
    const agent = helper(
      t,
      `
        const result = {...message, backend: '${backend}', candidates: 1, windowToken: '7'};
        switch (requestId % 5) {
          case 2: return send({...result, ok: false, error: 'Windows automation failed. [forms.Tree]'});
          case 3: return send({...result, ok: false, error: 'Unsupported renderer. [forms.' +
            (op === 'exactButtonText' ? 'ButtonNative' : 'TabNative') + ']'});
          default: return send({...result, matched: requestId % 5 !== 4});
        }
      `,
      { kind: 'windows', backend },
    );
    for (const [op, stage] of [['exactButtonText', 'ButtonNative'], ['exactTabSelection', 'TabNative']]) {
      const check = (value) => agent.call({ op, name: '@id:Output', value });
      assert.equal((await check('Save copy')).matched, true);
      await assert.rejects(check('Save'), /Windows automation failed\. \[forms\.Tree\]/);
      await assert.rejects(check('Save'), (error) => {
        assert.ok(error.message.startsWith('Unsupported renderer. [forms.' + stage + ']'));
        assert.doesNotMatch(error.message, /Output|Save/);
        return true;
      });
      assert.equal((await check('Save')).matched, false);
      assert.equal((await check('Save copy')).matched, true);
    }
    await agent.close();
  });
}

test('scoped Windows commands require complete ID paths and verified responses', async (t) => {
  const windows = { kind: 'windows' };
  const good = 'exact-name @scope:desk/ledger/state = Paid';
  assert.ok(validStep(good, windows));
  assert.ok(!validStep(good, { kind: 'web' }));
  assert.ok(validStep('click @scope:desk/state', windows));
  assert.ok(validStep('fill @scope:desk/amount = 15', windows));
  for (const malformed of [
    'fill  @scope:desk/amount = 15',
    'fill @scope:desk/amount = 15 = 20',
    'fill  @scope:desk/amount = 15 = 20',
    'fill \t@scope:desk//amount = 15',
    'fill  @scope:desk/amount = ',
  ]) {
    assert.equal(validStep(malformed, windows), false);
    assert.equal(validStep(malformed), false);
  }
  for (const bad of ['state', 'desk/', '/state', 'desk//state', 'desk/ledger/otp', 'desk/ledger/state|click',
    'desk/' + 'pane/'.repeat(8) + 'state']) {
    assert.ok(!validStep('click @scope:' + bad, windows));
    assert.ok(!validStep('fill @scope:' + bad + ' = Paid', windows));
  }
  for (const op of ['scope.exactName', 'scope.exactButtonText', 'scope.exactTabSelection']) {
    const agent = helper(t, `send({...message, backend:'uia2', candidates:1, windowToken:'41',
      pending:false, text:'', controls:[], windowIdentity:'a'.repeat(64)})`);
    await agent.call({ op: 'inspect' });
    await assert.rejects(agent.call({ op }), /Incomplete Windows response/);
  }
});

test('scoped results must identify the inspected window and retain its approved candidate count', async (t) => {
  for (const op of ['state.select-item', 'scope.click', 'scope.fill', 'scope.exactName', 'scope.exactButtonText', 'scope.exactTabSelection']) {
    for (const [count, choose, change] of [
      [1, false, { candidates: null }],
      [1, false, { candidates: 0 }],
      [1, false, { candidates: 2 }],
      [1, false, { selected: true }],
      [1, false, { windowToken: null }],
      [1, false, { windowToken: '42' }],
      [2, false, { selected: true }],
      [2, true, { selected: false }],
      [2, true, { windowToken: '42' }],
      [2, true, { candidates: 3 }],
      [2, true, { candidates: 1, selected: false }],
      [1, false, null],
      [2, true, null],
    ]) {
      const agent = helper(t, `
        const target = { ...message, backend: 'uia2', candidates: ${count}, windowToken: '41' };
        if (op === 'selectWindow') return send(target);
        if (op === 'inspect') return send({ ...target, pending: false, text: '', controls: [], windowIdentity: 'a'.repeat(64) });
        send({ ...target, selected: ${choose}, matched: true, ...${JSON.stringify(change)} });
      `);
      if (choose) await agent.call({ op: 'selectWindow', choice: 1 });
      await agent.call({ op: 'inspect' });
      if (change) {
        await assert.rejects(agent.call({ op }), /Incomplete Windows response/);
        if (count > 1 && !choose) {
          assert.equal(agent.sequence, 1, 'An ambiguous inspection must stop dispatch');
          await agent.close();
        }
      }
      else {
        assert.equal((await agent.call({ op })).windowToken, '41');
        await agent.close();
      }
    }
  }
});

test('state operations need a fresh inspection and positive confirmation', async (t) => {
  for (const matched of ['undefined', 'false', '"true"']) {
    const agent = helper(t, `
      const target = {...message, backend:'uia2', candidates:1, windowToken:'41'};
      if (op === 'inspect') return send({...target, pending:false, text:'', controls:[], windowIdentity:'a'.repeat(64)});
      send({...target, matched:${matched}});
    `);
    const request = { op: 'state.set-check', name: '@id:archive', value: 'OFF' };
    await assert.rejects(agent.call(request), /Inspect the approved window/);
    await agent.call({ op: 'inspect' });
    await assert.rejects(agent.call(request), /Incomplete Windows response/);
  }
});

test('a reviewed graceful close can outlast the default native call timeout', async t => {
  const agent = helper(t, `
    setTimeout(() => send({...message, cleanup:'active', candidates:1, matched:true,
      windowToken:'5', pending:false, backend:'uia2'}), 300);
  `, { kind: 'windows', backend: 'uia2', timeout: 100 });
  const result = await agent.call({ op: 'requestExit', expected: '5', timeoutMs: 3000 }, 3000);
  assert.equal(result.windowToken, '5');
});

test('exit receipts never accept cleanup, ambiguous ownership or missing observations', async t => {
  for (const extra of ["cleanup:'closed'", 'candidates:2', 'matched:null', 'windowToken:null', 'pending:true']) {
    const agent = helper(t, `send({...message, cleanup:'active', candidates:1, matched:true,
      windowToken:'5', pending:false, backend:'uia2', ${extra}});`);
    await assert.rejects(agent.call({ op: 'observeExit', expected: '5' }), /Incomplete Windows response/);
  }
});

// The Windows fixture exercises real popup ownership. Exercise the runner's
// request sequence here, including an error after a possible selection.
for (const backend of ['uia2', 'uia3']) {
  test(backend + ' keeps dropdown steps pinned and never replays uncertain selection',
    { skip: process.platform === 'win32' }, async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'dropdown-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const log = join(root, 'requests');
      const agent = join(root, 'agent.cjs');
      await writeFile(agent, `#!/usr/bin/env node
        const { appendFileSync } = require('node:fs');
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const { op, requestId, name, value } = JSON.parse(line);
          appendFileSync(${JSON.stringify(log)}, [op, name, value].filter(Boolean).join(' ') + '\\n');
          const error = op === 'state.select-item' && ({
            East: 'Multiple dropdown items match.',
            Nor: 'No exact dropdown item matches.',
            South: 'Window set changed.'
          })[value];
          console.log(JSON.stringify({ op, requestId, backend: '${backend}', ok: !error, error,
            focusRequired: value === 'South', candidates: value === 'South' ? 2 : 1,
            windowToken: '17', matched: !error, pending: false, controls: [], text: '',
            windowIdentity: 'a'.repeat(64), cleanup: op === 'close' ? 'closed' : 'active' }));
        });
      `, { mode: 0o700 });
      const session = await openSession({ kind: 'windows', backend, agent, path: 'fixture' });
      try {
        assert.equal((await session.snapshot()).windowToken, '17');
        await assert.rejects(session.step('select-item @id:Region = East'), /Multiple dropdown items/);
        await assert.rejects(session.step('select-item @id:Region = Nor'), /No exact dropdown item/);
        await session.step('select-item @id:Region = North');
        await session.step('select-item @scope:Main/Region = North');
        await session.step('set-check @id:Archive = ON');
        await assert.rejects(session.step('select-item @id:Region = South'), /Window set changed/);
      } finally {
        await session.close();
      }
      assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), [
        'launch', 'snapshot',
        'inspect', 'state.select-item @id:Region East',
        'inspect', 'state.select-item @id:Region Nor',
        'inspect', 'state.select-item @id:Region North',
        'inspect', 'state.select-item @scope:Main/Region North',
        'inspect', 'state.set-check @id:Archive ON',
        'inspect', 'state.select-item @id:Region South',
        'close',
      ]);
    });
}
