// Run on an unlocked test desktop with the published helper and disposable fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sessionMap } from '../../apps/api/navigation.mjs';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../../apps/runner/engine.mjs';

const path = resolve(process.argv[2]);
const scratch = await mkdtemp(join(tmpdir(), 'runner-transitions-'));
process.env.QA_BUDDY_DESKTOP_ALLOWLIST = dirname(path);
process.env.QA_BUDDY_DESKTOP_ARTIFACTS = scratch;
const profiles = [
  { id: 'operator', method: 'existing', verifyText: 'Verified operator', expiredText: 'Session expired' },
];
async function expectView(session, text) {
  for (let i = 0; ; i++) {
    try {
      await session.step('see ' + text);
      return;
    } catch (error) {
      if (i >= 15 || !/^(Focus the approved|Text not found|Active window changed)/.test(error.message))
        throw error;
      await delay(250);
    }
  }
}

async function check(backend, mode) {
  const actions = join(scratch, backend + '-' + mode);
  await rm(actions, { force: true });
  const pidFile = actions + '.pid';
  process.env.QA_BUDDY_FIXTURE_PID = pidFile;
  process.env.QA_BUDDY_FIXTURE_MODE = mode;
  process.env.QA_BUDDY_FIXTURE_ACTIONS = actions;
  const app = { id: 'fixture', kind: 'windows', path, backend, profiles };
  const blocked = {
    'hidden-root': ['rootHidden', 'unknown'],
    'hidden-intermediate': ['intermediateHidden', 'observed'],
    'hidden-intermediate-unowned': ['intermediateOwnerAbsent', 'unknown'],
    'hidden-intermediate-other': ['intermediateOwnerDifferent', 'unknown'],
    'hidden-intermediate-ambiguous': ['intermediateHidden', 'unknown'],
  }[mode];
  const modal =
    !!blocked ||
    [
      'owned-modal',
      'expired-modal',
      'missing-owner',
      'duplicate-owner',
      'intermediate-modal',
      'expired-intermediate',
    ].includes(mode);
  const modeless = ['two-window', 'owned-modeless', 'unowned-modeless', 'other-owner-modeless'].includes(
    mode,
  );
  const auth = modal || modeless || ['handoff', 'wrong-account', 'crowded'].includes(mode);
  process.env.QA_BUDDY_WINDOWS_HANDOFF_MS = '7500';
  if (mode === 'wrong-account') {
    await assert.rejects(openSession(app, { profile: 'operator' }), (e) => e.authRequired === true);
    return;
  }
  if (mode === 'ambiguous') {
    await assert.rejects(openSession(app), /Multiple eligible windows/);
    return;
  }
  const session = await openSession(app, auth ? { profile: 'operator', execution: 'supervised' } :
    mode === 'mixed-task' ? { execution: 'supervised' } : {});
  try {
    if (mode === 'mixed-task') {
      await session.snapshot();
      const view = await session.snapshot(true);
      assert.equal(view.partial, false);
      assert.deepEqual(view.coverageReasons, []);
      assert(!view.controls.some(c => c.automationId === 'PrivateInput'));
      assert(view.controls.every(c => !c.treeUnique));
      await session.step('fill @id:City = Testville', { taskStamp: view.taskStamp, receipt: randomUUID() });
      const filled = await session.snapshot(true);
      const map = sessionMap('windows');
      map.observe(filled);
      const action = 'click @id:NextPage';
      await session.step(action, { taskStamp: filled.taskStamp });
      const after = await session.snapshot(true);
      assert.equal(after.controls.find(c => c.automationId === 'NextPage')?.enabled, false);
      map.observe(after, action);
      assert.deepEqual(map.result.screens.at(-1).journey, ['@id:NextPage']);
      return;
    }
    if (modeless) {
      await assert.rejects(
        session.step('shortcut F8 -> @id:OrdersPanel'),
        /Window set changed|Active window changed|outcome unknown/,
      );
      await delay(350);
      const choices = await session.windows();
      assert.equal(choices.length, 2);
      await assert.rejects(
        session.selectWindow(choices.find((c) => !c.active).number),
        /Active window changed/,
      );
      const active = (await session.windows()).find((c) => c.active);
      if (mode === 'unowned-modeless' || mode === 'other-owner-modeless') {
        const reason = mode === 'unowned-modeless' ? 'ownerAbsent' : 'ownerDifferent';
        await assert.rejects(
          session.selectWindow(active.number),
          (error) => error.authRequired && error.identityReason === reason,
        );
      } else {
        await session.selectWindow(active.number);
        assert((await session.lookup('@id:OrdersPanel')).enabled);
      }
      assert.equal(await readFile(actions, 'utf8'), 'F');
      return;
    }
    if (modal) {
      const submit = session.step('submit @id:Primary -> @id:ResultsPanel');
      if (blocked) {
        const [reason, status] = blocked;
        await assert.rejects(
          submit,
          (error) => error.identityReason === reason && error.destinationStatus === status,
        );
        // Observe again. No second submit and no input into the dialog.
        await assert.rejects(
          session.snapshot(),
          (error) => error.authRequired && error.identityReason === reason,
        );
      } else if (mode === 'owned-modal' || mode === 'intermediate-modal') {
        const timing = await submit;
        assert(timing.scans >= 2 && timing.scanMs >= 0);
        assert((await session.lookup('@id:Add')).enabled);
      } else {
        const failure = {
          'expired-modal': 'expired',
          'missing-owner': 'ownerMissing',
          'duplicate-owner': 'ownerAmbiguous',
          'expired-intermediate': 'ownerExpired',
        }[mode];
        await assert.rejects(
          submit,
          (error) =>
            error.authRequired && error.identityReason === failure && error.destinationStatus === 'observed',
        );
      }
      assert.equal(await readFile(actions, 'utf8'), '1');
      return;
    }
    if (mode === 'uppercase') {
      await session.step('activate-fill @id:SearchInput = Qa123');
      await session.step('click @id:Primary');
      await expectView(session, 'Matched QA123');
      return;
    }
    async function tabSequence(selector, expected, negatives, ownerDrawn = false) {
      const id = selector.split(/[:/]/).at(-1);
      let refusal;
      if (backend === 'uia2') {
        const pid = await readFile(pidFile, 'utf8');
        const { stdout } = await promisify(execFile)(path, ['--probe-tabs', pid, id], { timeout: 15000 });
        const property = stdout.trim();
        assert.match(property, /^[A-Za-z.]+$/);
        console.log('UIA2 tab probe', id, property);
        if (property !== 'supported') {
          const reason = property === 'SelectionItem'
            ? 'Tab SelectionItem pattern is unavailable.'
            : 'uia2 cannot verify tab property ' + property + '.';
          refusal = reason + ' Start a new Windows session with UIA3. [forms.Selection]';
        }
      }
      for (const value of [expected, ...negatives, expected]) {
        const view = await session.snapshot();
        assert.equal(view.backend, backend);
        const step = session.step('exact-tab-selection ' + selector + ' = ' + value);
        if (refusal || ownerDrawn) {
          const reason = refusal ?? 'Cannot verify native tab header rendering. [forms.TabNative]';
          const op = selector.startsWith('@scope:') ? 'scope.exactTabSelection' : 'exactTabSelection';
          await assert.rejects(step, (error) =>
            error.message.startsWith(reason + ' [' + backend + ' · ' + op + ' #'));
        } else if (value !== expected)
          await assert.rejects(step, { message: 'Exact Windows property did not match.' });
        else await step;
      }
      // A missing property invalidates the window pin before the next checkpoint.
      if (refusal) await session.snapshot();
    }
    if (mode === 'forms-state') {
      for (const label of ['Nor', 'East', 'South', 'north'])
        await assert.rejects(session.step('select-item @id:Region = ' + label), /dropdown item/i);
      await assert.rejects(session.step('select-item @id:Region = West'), /unique dropdown item/i);
      await assert.rejects(session.step('set-check @id:Finish = ON'), /control type/i);
      await assert.rejects(session.step('select-item @id:Alias = Ridge'), /exact native dropdown item/i);
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      await session.step('select-item @id:Alias = Plain');
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      await session.step('set-check @id:Cycle = ON');
      await assert.rejects(session.step('set-check @id:Cycle = OFF'), /two-state checkbox/);
      await session.step('set-check @id:Cycle = ON');
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      await assert.rejects(session.step('set-check @id:Revert = ON'), /confirm requested check state/);
      await session.step('set-check @id:Revert = OFF');
      for (const prefix of ['@scope:Main/', '@id:']) {
        await session.step('select-item ' + prefix + 'Region = North');
        await session.step('set-check ' + prefix + 'Archive = ON');
        await session.step('set-radio ' + prefix + 'Local = ON');
      }
      await session.step('set-check @id:Archive = OFF');
      await session.step('exact-name @id:Finish = Complete');
      assert.equal(await readFile(actions, 'utf8'), 'VLCRC');
      await assert.rejects(session.step('select-item @id:Changing = Middle'), /dropdown item/i);
      assert.equal(await readFile(actions, 'utf8'), 'VLCRCD');
      await session.step('select-item @id:Changing = Start');
      await assert.rejects(session.step('select-item @id:Closing = River'), /multiple dropdown items match/i);
      assert.equal(await readFile(actions, 'utf8'), 'VLCRCDM');
      await session.step('select-item @id:Closing = Forest');
      await session.step('select-item @id:Closing = Forest');
      await session.step('exact-name @id:Finish = Complete');
      return;
    }
    if (mode === 'stock-tabs') {
      await tabSequence('@id:Workspace', 'Project list', ['Project']);
      await tabSequence('@scope:Main/Workspace', 'Project list', ['Project']);
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      return;
    }
    if (mode === 'checkpoint-button' || mode === 'checkpoint-tabs') {
      if (mode === 'checkpoint-tabs') await tabSequence('@id:Options', 'Save copy', ['Save']);
      await session.step('exact-button-text @id:Export = Save copy');
      await assert.rejects(session.step('exact-button-text @id:Export = Save'), {
        message: 'Exact Windows property did not match.',
      });
      await session.step('exact-button-text @id:Export = Save copy');
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      return;
    }
    if (mode === 'checkpoint') {
      await session.step('exact-button-text @id:Primary = Open');
      await assert.rejects(
        session.step('exact-button-text @id:Painted = Stored'),
        /Cannot verify native button caption rendering\. \[forms\.ButtonNative\]/,
      );
      await tabSequence('@id:Views', 'History', ['Archive', 'Hist', 'Overview', 'Sections']);
      await tabSequence('@id:CustomHeaders', 'HiddenLabel', [], true);
      for (const step of [
        'exact-button-text @id:Primary = Ope',
        'exact-button-text @id:Primary = Launch',
      ]) await assert.rejects(session.step(step), { message: 'Exact Windows property did not match.' });
      await session.step('exact-button-text @id:Primary = Open');
      await assert.rejects(
        session.step('exact-button-text @id:Disabled = Blocked'),
        /Cannot verify a readable control/,
      );
      for (const operation of ['exact-button-text', 'exact-tab-selection']) {
        for (const id of ['ApiKey', 'OTP', 'credentialField', 'verification_code']) {
          await assert.rejects(
            session.step(operation + ' @id:' + id + ' = Sample'),
            /Expected a non-sensitive AutomationId/,
          );
        }
      }
      for (const step of [
        'exact-button-text @id:Repeat = First',
        'exact-button-text @id:PrivateInput = Search',
      ]) await assert.rejects(session.step(step), /Missing, inaccessible or ambiguous AutomationId/);
      await assert.rejects(
        session.step('exact-tab-selection @id:Primary = Launch'),
        /Cannot verify a unique Windows Forms control/,
      );
      await session.step('exact-name @id:Status = QA-123');
      await assert.rejects(session.step('exact-name @id:Status = QA-12'), /did not match/);
      // A rejected prefix check leaves the session usable.  The retry must
      // independently re-read the control and confirm the exact value.
      await session.step('exact-name @id:Status = QA-123');
      return;
    }
    if (mode === 'replaced' || mode === 'extra') {
      await session.step('click @id:Primary');
      await assert.rejects(
        session.step('shortcut F8 -> @id:OrdersPanel'),
        /fresh snapshot|Window set changed|unchanged/,
      );
      await delay(250);
      assert.equal(await readFile(actions, 'utf8'), '1');
      return;
    }
    if (mode === 'custom') {
      const view = await session.snapshot();
      assert(view.truncated && !view.controls.some((c) => c.automationId === 'OrdersGroup'));
      assert((await session.lookup('@id:OrdersGroup')).enabled);
      assert(Array.isArray((await session.lookup('Open orders')).patterns));
      assert((await session.lookup('@id:Primary')).patterns.some((p) => /invoke/i.test(p)));
      await assert.rejects(session.lookup('Open'), /More than one/);
      await assert.rejects(session.lookup('Secret field'), /No visible control/);
      await session.step('available @id:OrdersGroup');
      await session.step('shortcut F8 -> @id:OrdersPanel');
      await session.step('see Orders opened');
      await session.step('fill @id:SearchInput = QA123');
      await assert.rejects(
        session.step('submit @id:Primary -> @id:ResultsPanel'),
        (error) =>
          /Outcome unknown/.test(error.message) &&
          ['notObserved', 'unknown'].includes(error.destinationStatus),
      );
      await assert.rejects(session.step('submit @id:Primary -> @id:ResultsPanel'), /fresh snapshot/);
      assert.equal(await readFile(actions, 'utf8'), 'F1');
      await session.snapshot();
      await session.step('activate-fill @id:SearchInput = QA123');
      await session.step('submit @id:Primary -> @id:ResultsPanel');
      await session.step('see Results loaded');
      await assert.rejects(session.step('submit @id:Primary -> @id:ResultsPanel'), /already visible/);
      assert.equal(await readFile(actions, 'utf8'), 'F1M1');
      return;
    }
    if (mode === 'uncertain') {
      await session.step('fill @id:SearchInput = once');
      await assert.rejects(session.step('click @id:Primary'), /outcome unknown/);
      await assert.rejects(session.step('click @id:Primary'), /fresh snapshot/);
      await delay(1200);
      await expectView(session, 'Matched once');
      assert.equal(await readFile(actions, 'utf8'), '1');
      return;
    }
    if (auth) {
      if (mode === 'crowded') {
        const view = await session.snapshot();
        assert(view.truncated && view.controls.length === 200);
        assert(!view.controls.some((c) => c.name === 'Verified operator'));
      } else await session.step('see Verified operator');
      await session.step('available @id:Primary');
      return;
    }
    if (mode === 'main') {
      await session.step('see Ready');
      await session.step('click @id:Details');
    }
    await expectView(session, 'Synthetic modal');
    await assert.rejects(session.step('click Open'), /ambiguous/);
    await session.step('click @id:Cancel');
    await expectView(session, 'Ready');
    await session.step('fill @id:SearchInput = QA123');
    await session.step('click @id:Primary');
    await expectView(session, 'Matched QA123');
    assert.equal(await readFile(actions, 'utf8'), mode === 'main' ? '111' : '11');
  } finally {
    assert.equal((await session.close()).cleanup, 'closed');
  }
}
const ready = join(scratch, 'ready');
const watcherActions = join(scratch, 'watcher-actions');
const watcher = spawn(path, [], {
  env: {
    ...process.env,
    QA_BUDDY_FIXTURE_MODE: 'watcher',
    QA_BUDDY_WATCHER_READY: ready,
    QA_BUDDY_FIXTURE_ACTIONS: watcherActions,
  },
  stdio: 'ignore',
});
try {
  for (let i = 0; i < 100 && !(await readFile(ready).catch(() => null)); i++) await delay(100);
  assert.equal(await readFile(ready, 'utf8'), 'ready');
  for (const backend of ['uia3', 'uia2']) {
    const modes = process.argv.slice(3);
    for (const mode of modes.length
      ? modes
      : [
          'modal',
          'main',
          'mixed-task',
          'uncertain',
          'handoff',
          'wrong-account',
          'crowded',
          'ambiguous',
          'custom',
          'two-window',
          'owned-modeless',
          'unowned-modeless',
          'other-owner-modeless',
          'hidden-root',
          'hidden-intermediate',
          'hidden-intermediate-unowned',
          'hidden-intermediate-other',
          'hidden-intermediate-ambiguous',
          'intermediate-modal',
          'expired-intermediate',
          'owned-modal',
          'expired-modal',
          'missing-owner',
          'duplicate-owner',
          'uppercase',
          'checkpoint-button',
          'checkpoint-tabs',
          ...(backend === 'uia3' ? ['forms-state'] : []),
          'stock-tabs',
          'checkpoint',
          'replaced',
          'extra',
        ]) {
      try {
        await check(backend, mode);
        console.log('PASS', backend, mode);
      } catch (error) {
        console.error('FAIL', backend, mode, error.message);
        process.exitCode = 1;
      }
    }
  }
  assert.equal(watcher.exitCode, null);
  await assert.rejects(readFile(watcherActions), { code: 'ENOENT' });
} finally {
  if (watcher.exitCode == null) {
    const closed = once(watcher, 'exit');
    watcher.kill();
    await closed;
  }
  await rm(scratch, { recursive: true, force: true });
}
