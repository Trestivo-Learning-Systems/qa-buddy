import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonLineAgent } from './engine.mjs';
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
