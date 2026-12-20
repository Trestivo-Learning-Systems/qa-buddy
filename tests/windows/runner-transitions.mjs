// Run on an unlocked test desktop with the published helper and disposable fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exploreGoal, inspectShortcut, sessionMap } from '../../apps/api/navigation.mjs';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../../apps/runner/engine.mjs';
import { recordVideo } from '../../apps/runner/video.mjs';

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

const containerTypes = { pane: 'Pane', group: 'Group', bar: 'ToolBar', list: 'List' };
const unreadableModes = ['toolbar-custom-private', 'toolbar-custom-private-title', 'toolbar-custom-fault'];
const inlineMenuModes = [
  ...Object.keys(containerTypes).flatMap(type => [`toolbar-container-${type}`, `toolbar-container-${type}-partial`]),
  'toolbar-title-menu', 'toolbar-custom-title', 'toolbar-menu', 'toolbar-pane', 'toolbar-toolmenu', 'toolbar-list', 'toolbar-list-overflow', 'toolbar-group', 'toolbar-expanded',
  'toolbar-expanded-offscreen', 'toolbar-expanded-empty', 'toolbar-leaf', 'toolbar-sibling', 'toolbar-tree', 'toolbar-tree-partial', 'toolbar-split', 'toolbar-button', 'toolbar-combo', 'toolbar-custom', 'toolbar-custom-menu',
];
const ownedStep = 'shortcut owned F6 -> @id:FinderHeading';
const toolbarStep = 'shortcut F6 -> @id:FinderHeading';
async function check(backend, mode, replay = undefined, sandboxMenus = false, supervised = false, video = false) {
  const inlineMenu = inlineMenuModes.includes(mode);
  const duplicateTitle = mode === 'toolbar-title';
  const coverageGap = mode === 'toolbar-dialog' ? 'skippedWindow' : mode === 'toolbar-deep' ? 'depthLimit' : null;
  const incomplete = coverageGap || unreadableModes.includes(mode);
  const overflowMenu = mode.startsWith('toolbar-tree') || mode === 'toolbar-list-overflow' || mode === 'toolbar-container-list-partial';
  const closedLauncher = ['toolbar-custom-closed', 'toolbar-custom-menu-closed', 'toolbar-split-closed', 'toolbar-button-closed'].includes(mode);
  const customId = mode.startsWith('toolbar-custom-menu') ? 'FinderMenu' : 'CardOptions';
  const menuType = mode.startsWith('toolbar-custom') ? 'Custom' : mode.startsWith('toolbar-button') ? 'Button' : mode === 'toolbar-combo' ? 'ComboBox' : mode.startsWith('toolbar-split') ? 'SplitButton' : mode.startsWith('toolbar-list') ? 'List' : mode === 'toolbar-toolmenu' ? 'ToolBar' : mode.startsWith('toolbar-group') ? 'Group' : mode.startsWith('toolbar-tree') ? 'Tree' : ['toolbar-expanded', 'toolbar-expanded-offscreen', 'toolbar-expanded-empty', 'toolbar-leaf'].includes(mode) ? 'MenuItem' : mode === 'toolbar-pane' ? 'Pane' : 'Menu';
  function assertMenuEvidence(view) {
    if (mode.startsWith('toolbar-container-')) {
      const type = containerTypes[mode.split('-')[2]];
      assert(view.controls.some(c => c.controlType === type && !c.automationId && c.expanded));
      assert(!view.shortcutStamp && !view.shortcutMatch);
      if (overflowMenu) {
        assert(view.truncated);
        assert(!view.controls.some(c => c.automationId === 'FinderHeading'));
      }
      return;
    }
    if (mode.startsWith('toolbar-title-menu') || mode === 'toolbar-custom-title') {
      // The title bar and its popup are excluded from the public inventory.
      assert(!view.controls.some(c => c.controlType === 'TitleBar' || c.automationId === 'CardOptions' || c.name === 'Options'));
      assert(!view.shortcutStamp && !view.shortcutMatch);
      return;
    }
    if (mode.startsWith('toolbar-tree')) {
      assert(view.truncated);
      assert(view.controls.some(c => c.controlType === 'Tree' && c.automationId === 'CardOptions' && c.expanded));
      assert(!view.controls.some(c => c.automationId === 'FinderHeading'));
      assert(!view.shortcutStamp && !view.shortcutMatch);
      return;
    }
    if (menuType === 'Custom') assert(view.controls.some(c =>
      c.controlType === 'Custom' && c.automationId === customId && c.expanded));
    if (['Button', 'SplitButton', 'ComboBox'].includes(menuType)) assert(view.controls.some(c => c.controlType === menuType && c.expanded));
    if (overflowMenu) {
      assert(view.truncated);
      assert(!view.controls.some(c => c.automationId === 'FinderHeading'));
      assert(!view.shortcutStamp && !view.shortcutMatch);
    }
    if (['toolbar-expanded-offscreen', 'toolbar-expanded-empty'].includes(mode)) {
      assert(!view.controls.some(c => c.controlType === 'MenuItem'));
      assert(view.controls.some(c => c.automationId === 'FinderHeading' && !c.uniqueShortcutId && !c.uniqueShortcutName));
      assert(!view.shortcutMatch);
      assert(!view.shortcutStamp);
      return;
    }
    assert(view.controls.some(c => c.controlType === menuType && (menuType !== 'MenuItem' || !!c.expanded === (mode === 'toolbar-expanded')) &&
      (!['Button', 'Pane', 'Group', 'ToolBar', 'List'].includes(menuType) || c.automationId === 'FinderMenu')));
  }
  if (sandboxMenus) process.env.QA_BUDDY_SANDBOX_MENUS = path;
  else delete process.env.QA_BUDDY_SANDBOX_MENUS;
  const actions = join(scratch, backend + '-' + mode);
  await rm(actions, { force: true });
  if (mode === 'toolbar-custom-fault') await rm(actions + '.reads', { force: true });
  const pidFile = actions + '.pid';
  process.env.QA_BUDDY_FIXTURE_PID = pidFile;
  const defaultExit = mode === 'verified-exit-no-handoff';
  process.env.QA_BUDDY_FIXTURE_MODE = defaultExit ? 'verified-exit' : mode;
  process.env.QA_BUDDY_FIXTURE_ACTIONS = actions;
  if (mode === 'verified-exit-delayed' || mode === 'verified-exit-preflight') {
    await promisify(execFile)(path, [], { timeout: 12000 });
    assert.equal(await readFile(actions, 'utf8'),
      mode === 'verified-exit-preflight' ? 'replacement-refusedforeign-refusedrefusedprompt-open' : 'responsive');
    return;
  }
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
  if (defaultExit) delete process.env.QA_BUDDY_WINDOWS_HANDOFF_MS;
  else process.env.QA_BUDDY_WINDOWS_HANDOFF_MS = '7500';
  if (['verified-exit-launch-warning', 'verified-exit-launch-thread', 'verified-exit-signin-warning',
    'verified-exit-signin-helper', 'verified-exit-signin-virtual'].includes(mode)) {
    const exitStep = 'verified-exit fixture @id:Main within 8s row 1';
    try {
      await assert.rejects(
        openSession(app, { profile: 'operator', exitStep, execution: 'supervised' }),
        /Unexpected window/,
      );
    } finally {
      await writeFile(pidFile + '.finish', 'finish');
    }
    for (let i = 0; i < 50; i++) {
      if ((await readFile(actions, 'utf8').catch(() => '')).endsWith('still-open')) break;
      await delay(100);
    }
    assert.equal(await readFile(actions, 'utf8'), 'showngonestill-open');
    return;
  }
  const changedDuringProbe = ['verified-exit-expired', 'verified-exit-remapped'].includes(mode);
  const cancelProbe = mode === 'verified-exit-cancel-probe';
  const embedded = mode === 'verified-exit-embedded' || mode === 'verified-exit-embedded-flash';
  const content = mode === 'verified-exit-content';
  const beforeClose = mode === 'verified-exit-before-close';
  const directRename = mode === 'verified-exit-signin-direct';
  const masked = mode === 'verified-exit-masked';
  const markerFlash = beforeClose || mode === 'verified-exit-marker-flash' || mode === 'verified-exit-signin-rename';
  const notice = mode === 'verified-exit-notice';
  const transientInline = mode === 'verified-exit-signin-inline';
  const inline = mode === 'verified-exit-inline';
  const password = mode === 'verified-exit-password';
  if (masked || directRename || markerFlash || transientInline || content || notice || password || inline || embedded || cancelProbe || changedDuringProbe || ['verified-exit-changed', 'verified-exit-prompt', 'verified-exit-timeout', 'verified-exit-cancel', 'verified-exit-wrong-root'].includes(mode)) {
    const timeout = mode.endsWith('timeout');
    const wrongRoot = mode.endsWith('wrong-root');
    const exitStep = 'verified-exit fixture @id:' + (wrongRoot ? 'Other' : 'Main') +
      ' within ' + (timeout ? 1 : 8) + 's row 1';
    const session = await openSession(app, { profile: 'operator', exitStep, execution: 'supervised' });
    try {
      if (beforeClose) {
        await writeFile(pidFile + '.flash', 'ready');
        for (let i = 0; i < 50; i++) {
          if (await readFile(actions, 'utf8').catch(() => '') === 'warningrestored') break;
          await delay(100);
        }
        assert.equal(await readFile(actions, 'utf8'), 'warningrestored');
        // Let the hook consume both events before requestExit starts.
        await delay(250);
      }
      if (wrongRoot || changedDuringProbe) {
        await assert.rejects(session.step(exitStep), /Signed-in root window could not be verified/);
      } else if (cancelProbe || mode.endsWith('cancel')) {
        const controller = new AbortController();
        const result = assert.rejects(session.step(exitStep, { signal: controller.signal }),
          cancelProbe ? /Exit dispatch cancelled.*requestExit/ : { name: 'AbortError' });
        if (cancelProbe) {
          for (let i = 0; i < 100; i++) {
            if (await readFile(actions, 'utf8').catch(() => '') === 'probing') break;
            await delay(30);
          }
        }
        controller.abort();
        await result;
      } else {
        const start = performance.now();
        await assert.rejects(session.step(exitStep), timeout ? /timed out/ : /Unexpected window/);
        if (timeout) assert.ok(performance.now() - start >= 950);
      }
    } finally {
      try {
        await assert.rejects(session.close(), cancelProbe
          ? /Exit dispatch cancelled.*unverified/ : /Session left open.*unverified/);
        await assert.rejects(
          openSession(app, { profile: 'operator', exitStep, execution: 'supervised' }),
          /Resolve the previous protected session/,
        );
      } finally {
        await writeFile(pidFile + '.finish', 'finish');
      }
    }
    // The embedded fixture records WM_CLOSE directly, even if closing is cancelled.
    const expected = mode === 'verified-exit-changed' ? 'gracefulchangedprompt-open' :
      masked ? 'maskedprompt-open' :
      directRename ? 'warningmatchedstill-open' : markerFlash ? 'warningrestoredstill-open' :
      transientInline ? 'showngonestill-open' : content ? 'contentprompt-open' : notice ? 'noticeprompt-open' :
      password ? 'protectedstill-open' : inline ? 'inlineprompt-open' :
      mode === 'verified-exit-embedded-flash' ? 'embeddedhiddenstill-open' :
      embedded ? 'embeddedprompt-open' :
      cancelProbe ? 'probingstill-open' : changedDuringProbe ? 'changedstill-open' :
      wrongRoot || mode.endsWith('cancel') ? 'still-open' :
      timeout ? 'gracefulstill-open' : 'gracefulprompt-open';
    for (let i = 0; i < 50; i++) {
      if (await readFile(actions, 'utf8').catch(() => '') === expected) break;
      await delay(100);
    }
    assert.equal(await readFile(actions, 'utf8'), expected);
    return;
  }
  const independent = mode === 'verified-exit-independent';
  if (independent || ['verified-exit-virtual', 'verified-exit-transient', 'verified-exit-thread', 'verified-exit-child', 'verified-exit-broker'].includes(mode)) {
    const exitStep = 'verified-exit fixture @id:Main within 8s row 1';
    const session = await openSession(app, { profile: 'operator', exitStep, execution: 'supervised' });
    try {
      await assert.rejects(session.step(exitStep), /Unexpected window/);
      assert.equal(await readFile(actions, 'utf8'), independent ? 'gracefulshown' : 'gracefulshowngone');
      const pid = Number(await readFile(pidFile, 'utf8'));
      for (let i = 0; ; i++) {
        try { process.kill(pid, 0); }
        catch (error) {
          if (error.code === 'ESRCH') break;
          throw error;
        }
        assert.ok(i < 50, 'Expected the main process to exit before cleanup');
        await delay(100);
      }
    } finally {
      try {
        if (independent) {
          await assert.rejects(session.close(), /Session left open.*unverified/);
          for (const options of [{ profile: 'operator', exitStep, execution: 'supervised' }, {}]) {
            await assert.rejects(openSession(app, options), /Resolve the previous protected session/);
          }
        } else {
          assert.equal((await session.close()).cleanup, 'closed');
        }
      } finally {
        if (independent) await writeFile(pidFile + '.finish', 'finish');
      }
    }
    if (!independent) return;
    for (let i = 0; i < 50; i++) {
      if ((await readFile(actions, 'utf8')).endsWith('prompt-open')) break;
      await delay(100);
    }
    assert.equal(await readFile(actions, 'utf8'), 'gracefulshownprompt-open');
    // The child records visibility just before exiting. Allow the guard to
    // observe the empty job, then prove a fresh reviewed session can run.
    process.env.QA_BUDDY_FIXTURE_MODE = 'verified-exit';
    let next;
    for (let i = 0; !next; i++) {
      try {
        next = await openSession(app, { profile: 'operator', exitStep, execution: 'supervised' });
      } catch (error) {
        if (i >= 10 || !/Resolve the previous protected session/.test(error.message)) throw error;
        await delay(100);
      }
    }
    try {
      assert.deepEqual(await next.step(exitStep), { exited: true });
    } finally {
      assert.equal((await next.close()).cleanup, 'closed');
    }
    return;
  }
  const grouped = mode === 'verified-exit-group';
  const populated = grouped || mode === 'verified-exit-populated';
  if (populated) app.profiles = [{ ...profiles[0], exitControls: [
    ...(grouped ? [{ id: 'Section', role: 'Group', name: 'Overview' }] : []),
    { id: 'Heading', role: 'Text', name: 'Catalog' },
    { id: 'BrowseAction', role: 'Button', name: 'Browse' },
  ] }];
  if (populated || defaultExit || mode === 'verified-exit' || mode === 'verified-exit-handoff' || mode === 'verified-exit-slow') {
    const exitStep = 'verified-exit fixture @id:Main within 8s row 1';
    const provider = mode === 'verified-exit-handoff'
      ? promisify(execFile)(path, ['--external-provider', pidFile + '.provider'], {
          env: { ...process.env, QA_BUDDY_FIXTURE_MODE: 'provider' },
          timeout: 15000,
        }).then(() => writeFile(pidFile + '.returned', 'done'))
      : undefined;
    const [session] = await Promise.all([
      openSession(app, { profile: 'operator', exitStep, execution: 'supervised' }),
      provider,
    ]);
    try {
      // A separate process opens and closes an unrelated same-title window.
      if (mode === 'verified-exit-handoff') {
        await promisify(execFile)(path, ['--background'], { timeout: 5000 });
        await promisify(execFile)(path, ['--flash-background'], { timeout: 5000 });
      }
      assert.deepEqual(await session.step(exitStep), { exited: true });
      assert.equal(await readFile(actions, 'utf8'), populated ? 'populatedgraceful' : 'graceful');
      await assert.rejects(session.step(exitStep), /approved exit/);
    } finally {
      await session.close();
    }
    return;
  }
  if (mode === 'wrong-account') {
    await assert.rejects(openSession(app, { profile: 'operator' }), (e) => e.authRequired === true);
    return;
  }
  if (mode === 'ambiguous') {
    await assert.rejects(openSession(app), /Multiple eligible windows/);
    return;
  }
  const driver = await openSession(app, auth ? { profile: 'operator', execution: 'supervised' } :
    supervised || mode === 'mixed-task' || (!replay && mode.startsWith('toolbar-')) ? { execution: 'supervised' } : {});
  let session = driver;
  let frames = 0;
  try {
    if (video) {
      session = await recordVideo({
        ...driver,
        async screenshot() {
          const png = await driver.screenshot();
          frames++;
          return png;
        },
      }, 'windows', { ...process.env, PACK_VIDEO_DIR: scratch, PACK_VIDEO_FFMPEG: path });
    }
    const hasLauncher = view => view.controls.some(c => c.controlType === 'Button' && c.automationId === 'OpenMenu');
    if (mode === 'protected-shortcut') {
      await session.snapshot();
      await assert.rejects(session.lookup('Secret field'), /No visible control/);
      const source = await session.snapshot(true);
      assert(!source.shortcutStamp);
      assert(!source.controls.some(c => c.automationId === 'PrivateInput'));
      await assert.rejects(session.step('shortcut F8 -> @id:OrdersPanel', {
        shortcutStamp: 'a'.repeat(64), binding: '',
      }), /Shortcut checks failed before dispatch|Shortcut evidence unavailable/);
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      return;
    }
    if (mode === 'grid-shortcut') {
      const source = await session.snapshot();
      assert(hasLauncher(source));
      const result = await session.step('shortcut F6 -> @id:ItemGrid');
      assert(result.scans >= 2);
      const after = await session.snapshot(true);
      assert.equal(after.windowToken, source.windowToken);
      assert.equal(after.candidates, 1);
      assert(hasLauncher(after));
      assert(after.controls.some(c => c.automationId === 'ItemGrid' && c.controlType === 'DataGrid'));
      assert.equal(await readFile(actions, 'utf8'), 'K');
      return;
    }
    if (mode.startsWith('toolbar-')) {
      await session.snapshot();
      const source = await session.snapshot(true);
      if (!source.shortcutStamp)
        console.log('Shortcut inspection', backend, mode, JSON.stringify({
          coverage: source.coverageReasons, exclusions: source.navigationExcluded,
        }));
      if (mode === 'toolbar-catalog') {
        assert(source.truncated && source.shortcutStamp && source.verifiesDestinationInput);
        assert(!source.bindings.F4);
        const steps = [];
        const options = {
          driver: { ...session, screenshot: async () => Buffer.from('synthetic') },
          approvedNavigation: async () => ({
            version: 'a'.repeat(64),
            script: 'shortcut F4 -> @id:CatalogPanel | fill @id:CatalogQuery = synthetic-value',
          }),
          kind: 'windows', target: 'app:fixture', goal: 'Open catalog lookup and stop before typing',
          shortcuts: [], route: {}, history: [], steps, observe() {},
          interpret: async () => ({ answer: 'Choose a reviewed shortcut' }),
        };
        const suggestion = await exploreGoal(options);
        const question = suggestion.clarification;
        assert(question?.keys?.includes('F4'), suggestion.guidance);
        await assert.rejects(readFile(actions), { code: 'ENOENT' });
        const result = await exploreGoal({ ...options, reply: {
          id: question.id, choice: question.keys.indexOf('F4'), confirmKey: 'F4',
        } });
        assert.deepEqual(steps, ['shortcut owned F4 -> @id:CatalogPanel'], result.guidance);
        assert.equal(await readFile(actions, 'utf8'), 'K');
        return;
      }
      if (mode === 'toolbar-hidden') {
        assert(!source.truncated);
        assert(source.navigationStamp);
        assert(!source.shortcutStamp);
        assert(!source.controls.some(c => ['HiddenMenu', 'EmptyMenu'].includes(c.automationId)));
        assert(!source.navigation.some(c => c.controlType === 'MenuShortcut'));
        for (const [id, label] of [['groupCards', 'F6 Cards'], ['groupOrders', 'F7 Orders']]) {
          assert(source.controls.some(c => c.automationId === id && c.controlType === 'Pane'));
          assert(source.controls.some(c => c.name === label));
          const fresh = await session.snapshot(true);
          await assert.rejects(session.step('click @id:' + id, { navigationStamp: fresh.navigationStamp }),
            /Navigation target changed/);
          await session.snapshot();
        }
        await assert.rejects(readFile(actions), { code: 'ENOENT' });
        return;
      }
      if (mode === 'toolbar-deep-source') {
        assert(source.coverageReasons.includes('depthLimit'));
        assert(!source.shortcutStamp);
        await assert.rejects(session.step(toolbarStep), /absence could not be verified/);
        await assert.rejects(readFile(actions), { code: 'ENOENT' });
        return;
      }
      if (['toolbar-title-menu-open', 'toolbar-open', 'toolbar-group-open', 'toolbar-custom-open', 'toolbar-custom-menu-open', 'toolbar-button-open', 'toolbar-split-open'].includes(mode)) {
        assertMenuEvidence(source);
        if (menuType === 'Group') {
          assert(source.controls.some(c => c.controlType === 'Group' && c.automationId === 'FinderMenu'));
          assert(source.controls.some(c => c.controlType === 'Pane' && c.automationId === 'groupFinder'));
        }
        assert(!source.controls.some(c => c.automationId === 'FinderHeading'));
        assert(!source.shortcutStamp);
        const steps = [];
        const result = await exploreGoal({
          driver: { snapshot: pinned => session.snapshot(pinned), screenshot: async () => Buffer.from('synthetic'),
            step: (...args) => session.step(...args) },
          shortcuts: [{ key: 'F6', label: 'Find card', expected: '@id:FinderHeading' }],
          kind: 'windows', target: 'app:fixture', goal: 'Find card', route: {}, history: [], steps,
          observe() {}, interpret: async () => ({ answer: 'Choose a shortcut', selector: toolbarStep }),
        });
        assert(!result.clarification?.keys?.includes('F6'));
        assert.deepEqual(steps, []);
        await session.snapshot();
        await assert.rejects(session.step(toolbarStep), /A menu is open/);
        await assert.rejects(readFile(actions), { code: 'ENOENT' });
        return;
      }
      const hasBar = view => view.controls.some(c => c.controlType === 'MenuBar' && c.automationId === 'MainMenu');
      if (mode === 'toolbar-pane') {
        assert(hasBar(source));
        assert.equal((source.navigation ?? []).some(c => c.controlType === 'MenuShortcut' &&
          c.selector === '@id:groupCards' && c.name === 'F6 Cards'), sandboxMenus);
        assert(source.controls.some(c => c.controlType === 'MenuItem' && c.menuBarItem && !c.expanded));
      }
      assert(source.shortcutStamp && !source.bindings.F6);
      if (mode === 'toolbar-custom-menu-closed') assert(!source.coverageReasons.includes('skippedWindow'));
      if (!closedLauncher && !inlineMenu && !incomplete && !duplicateTitle) assert(source.truncated);
      if (replay) {
        const sent = session.step(replay);
        if (mode === 'toolbar-owned' && replay === toolbarStep) {
          await assert.rejects(sent, error => error.focusRequired === true);
          if (supervised) {
            const choices = await session.windows();
            assert.equal(choices.length, 2);
            await session.selectWindow(choices.find(c => c.active).number);
            assert((await session.snapshot(true)).controls.some(c => c.automationId === 'FinderHeading'));
          } else {
            assert.equal(session.windows, undefined);
            await assert.rejects(session.snapshot(true));
          }
        } else if (mode === 'toolbar-owned') {
          assert((await sent).scans >= 2);
          const view = await session.snapshot(true);
          assert.equal(view.candidates, 2);
          assert.notEqual(view.windowToken, source.windowToken);
          assert(view.controls.some(c => c.automationId === 'FinderHeading' && c.uniqueShortcutId));
          await session.step('see Find a card');
        } else if (incomplete || duplicateTitle) {
          await assert.rejects(sent, error => error.destinationStatus === 'unknown');
          const reads = mode === 'toolbar-custom-fault' ? await readFile(actions + '.reads', 'utf8') : null;
          const ordinary = await session.snapshot();
          assert(ordinary.controls.some(c => c.automationId === 'FinderHeading'));
          if (mode === 'toolbar-custom-fault') {
            assert((await session.lookup('@id:FinderHeading')).enabled);
            await session.step('see Find a card');
            assert.match(reads, /^R+$/);
            assert.equal(await readFile(actions + '.reads', 'utf8'), reads);
          }
          const inspected = await session.snapshot(true);
          if (coverageGap) assert(inspected.coverageReasons.includes(coverageGap));
          assert(inspected.controls.some(c => c.automationId === 'FinderHeading' && !c.uniqueShortcutId));
        } else if (closedLauncher) {
          assert((await sent).scans >= 2);
          const inspected = await session.snapshot(true);
          assert(inspected.controls.some(c => c.automationId === 'FinderHeading' && c.uniqueShortcutId));
        } else if (inlineMenu) {
          await assert.rejects(sent, error => error.destinationStatus === 'unknown');
          const inspected = await session.snapshot();
          assertMenuEvidence(await session.snapshot(true));
          if (!overflowMenu) assert(inspected.controls.some(c => c.automationId === 'FinderHeading'));
        } else {
          await assert.rejects(sent, error => error.identityReason === 'ownerAbsent' && error.focusRequired === true);
        }
        assert.equal(await readFile(actions, 'utf8'), 'K');
        return;
      }
      const steps = [];
      if (mode === 'toolbar-owned' || mode === 'toolbar-overflow' || mode === 'toolbar-detach' || closedLauncher || inlineMenu || incomplete || duplicateTitle) {
        let result;
        const inspections = [];
        const options = {
          driver: {
            snapshot: async pinned => {
              const beforeRead = frames;
              const view = await session.snapshot(pinned);
              if (result && pinned) {
                if (video) assert(frames > beforeRead);
                inspections.push(view);
              }
              return view;
            },
            screenshot: async () => Buffer.from('synthetic'),
            step: async (...args) => {
              const beforeDispatch = frames;
              result = await session.step(...args);
              if (video) assert(frames > beforeDispatch);
              if (mode === 'toolbar-detach') {
                assert(result.matched && result.scans >= 2);
                await writeFile(pidFile + '.detach', 'detach');
                for (let i = 0; i < 100; i++) {
                  if (await readFile(pidFile + '.detached').catch(() => null)) break;
                  await delay(50);
                }
                assert.equal(await readFile(pidFile + '.detached', 'utf8'), 'ready');
              }
              return result;
            },
          },
          shortcuts: [{ key: 'F6', label: 'Find card', expected: '@id:FinderHeading' }],
          kind: 'windows', target: 'app:fixture', goal: 'Find card', route: {}, history: [], steps,
          observe() {}, interpret: async () => ({ answer: 'Choose a shortcut' }),
        };
        const { clarification } = await exploreGoal(options);
        assert.equal(result, undefined);
        const verified = await exploreGoal({ ...options, reply: {
          id: clarification.id, choice: clarification.keys.indexOf('F6'), confirmKey: 'F6',
        } });
        if (mode === 'toolbar-detach') {
          assert.equal(verified.more, false);
          assert.equal(verified.pendingShortcut, '@id:FinderHeading');
          assert.deepEqual(steps, []);
          assert.match(verified.guidance, /Window ownership unverified/);
          const choices = await session.windows();
          assert.equal(choices.length, 2);
          const selection = await session.selectWindow(choices.find(c => c.active).number);
          const inspected = await session.snapshot(true);
          assert.equal(inspected.windowToken, result.windowToken);
          assert.match(inspectShortcut(inspected, verified.pendingShortcut, selection), /visible.*No step recorded/);
          assert.equal(await readFile(actions, 'utf8'), 'K');
          return;
        }
        if (incomplete || duplicateTitle) {
          assert.equal(verified.more, false);
          assert.equal(verified.pendingShortcut, '@id:FinderHeading');
          assert.match(verified.guidance, duplicateTitle ? /Multiple destination matches/ : /Incomplete destination evidence/);
          assert.deepEqual(steps, []);
          const choices = await session.windows();
          assert.equal(choices.length, 1);
          await session.selectWindow(choices[0].number);
          for (let read = 0; read < 2; read++) {
            const inspected = await session.snapshot(true);
            if (coverageGap) assert(inspected.coverageReasons.includes(coverageGap));
            const headings = inspected.controls.filter(c => c.automationId === 'FinderHeading');
            assert(headings.some(c => c.uniqueShortcutId === false));
            if (unreadableModes.includes(mode)) {
              assert.equal(headings.length, 1);
              assert.equal(headings[0].uniqueShortcutName, false);
              assert(!inspected.shortcutStamp);
              if (mode !== 'toolbar-custom-fault')
                assert(!inspected.controls.some(c => c.automationId === 'CardOptions' || c.name === 'Options'));
            }
            if (duplicateTitle) {
              assert.equal(headings.length, 1);
              assert.equal(headings[0].name, 'Find a card');
              assert(!inspected.coverageReasons.includes('skippedWindow'));
            }
            assert(!inspected.shortcutMatch);
            assert.doesNotMatch(inspectShortcut(inspected, verified.pendingShortcut), /Expected control visible/);
          }
          assert.equal(await readFile(actions, 'utf8'), 'K');
          return;
        }
        if (inlineMenu) {
          assert.equal(verified.more, false);
          assert.equal(verified.pendingShortcut, '@id:FinderHeading');
          assert.match(verified.guidance, /Inline menu visible.*original window.*Focus unchanged/);
          assert.deepEqual(steps, []);
          const choices = await session.windows();
          assert.equal(choices.length, 1);
          await session.selectWindow(choices[0].number);
          const inspected = await session.snapshot(true);
          assert.equal(inspected.windowToken, source.windowToken);
          assertMenuEvidence(inspected);
          if (!overflowMenu) assert(inspected.controls.some(c => c.controlType === (mode === 'toolbar-combo' ? 'ListItem' : 'Text') && c.automationId === 'FinderHeading' &&
            c.uniqueShortcutId === false && c.uniqueShortcutName === false));
          const second = await session.snapshot(true);
          assertMenuEvidence(second);
          assert.equal(second.shortcutFocus, 'menu');
          assert(!second.shortcutMatch);
          assert.match(inspectShortcut(second, verified.pendingShortcut), /Read-only inspection.*No step recorded/);
          assert.doesNotMatch(inspectShortcut(second, verified.pendingShortcut), /Expected control visible/);
          if (mode === 'toolbar-pane') assert(hasBar(inspected));
          if (mode === 'toolbar-group' || mode === 'toolbar-toolmenu' || mode.startsWith('toolbar-list')) {
            assert(inspected.controls.some(c => c.controlType === 'Pane' && c.automationId === 'groupFinder'));
            assert(!inspected.navigation?.some(c => c.controlType === 'MenuShortcut' && c.automationId === 'groupFinder'));
          }
          assert(!inspected.shortcutStamp);
          assert.equal(inspected.shortcutFocus, 'menu');
          assert(!inspected.shortcutMatch);
          assert.doesNotMatch(inspectShortcut(inspected, verified.pendingShortcut), /Expected control visible/);
          assert.equal(await readFile(actions, 'utf8'), 'K');
          return;
        }
        assert(verified.more, verified.guidance);
        if (closedLauncher) {
          assert.deepEqual(steps, [toolbarStep]);
          assert.equal(result.windowToken, source.windowToken);
          assert.equal(inspections.length, 2);
          for (const view of inspections) {
            assert(view.controls.some(c => c.controlType === menuType && !c.expanded &&
              (menuType !== 'Custom' || (c.automationId === customId && c.collapsed)) &&
              (menuType !== 'Button' || c.automationId === 'FinderMenu')));
            if (mode === 'toolbar-custom-menu-closed') assert(!view.coverageReasons.includes('skippedWindow'));
            assert.equal(view.shortcutFocus, 'stable');
            assert.match(inspectShortcut(view, '@id:FinderHeading'), /Expected control visible/);
          }
          assert.equal(await readFile(actions, 'utf8'), 'K');
          return;
        }
        assert.deepEqual(steps, [ownedStep]);
        assert(result.matched && result.scans >= 2);
        assert.equal(result.shortcutEvidence.foreground, 'sameProcess');
        assert.equal(result.shortcutEvidence.focus, 'changed');
        assert.equal(inspections.length, 2);
        if (mode === 'toolbar-owned') {
          assert(hasLauncher(source));
          assert(inspections.every(hasLauncher));
        }
        const after = inspections[1];
        assert.equal(after.windowToken, result.windowToken);
        assert.notEqual(after.windowToken, source.windowToken);
        assert.equal(after.shortcutFocus, 'stable');
        assert.equal(after.shortcutMatch, '@id:FinderHeading');
        const unrelated = await session.snapshot(true);
        assert.equal(unrelated.windowToken, result.windowToken);
        assert(!unrelated.shortcutFocus && !unrelated.shortcutMatch);
        if (mode === 'toolbar-overflow') {
          assert(after.truncated && !after.controls.some(c => c.automationId === 'FinderHeading'));
          assert.match(inspectShortcut(after, '@id:FinderHeading'), /visible.*No step recorded/);
        } else {
          assert(after.controls.some(c => c.automationId === 'FinderHeading'));
          await session.step('click @id:ReturnHome');
          await assert.rejects(session.snapshot(true), error => {
            assert.equal(error.shortcutEvidence, undefined);
            assert.doesNotMatch(error.message, /scans? in|Focus changed|same process/i);
            assert.match(error.message, /fresh snapshot|window.*changed|Focus the approved/i);
            return true;
          });
        }
      } else {
        const sent = session.step(toolbarStep, { shortcutStamp: source.shortcutStamp, binding: '' });
        await assert.rejects(sent, error => error.shortcutEvidence?.reason === 'ownership' &&
          error.shortcutEvidence.scans === 0 && error.shortcutEvidence.foreground === 'sameProcess');
        const choices = await session.windows();
        const beforeSelection = frames;
        const selection = await session.selectWindow(choices.find(c => c.active).number);
        const inspected = await session.snapshot(true);
        assert(inspected.windowToken !== source.windowToken);
        assert.equal(inspected.shortcutFocus, 'changed');
        assert.equal(inspected.shortcutMatch, '@id:FinderHeading');
        assert.match(inspectShortcut(inspected, inspected.shortcutMatch, selection), /visible.*No step recorded/);
        if (video) assert(frames >= beforeSelection + 2);
      }
      assert.equal(await readFile(actions, 'utf8'), 'K');
      return steps[0];
    }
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
    if (mode === 'dropdown' || mode.startsWith('dropdown-')) {
      const original = await session.snapshot();
      assert.equal(original.backend, backend);
      assert.equal(original.candidates, 1);
      const select = (label) => session.step('select-item @id:Region = ' + label);
      if (mode === 'dropdown-focus') {
        await assert.rejects(select('North'), /Active window changed/);
        await assert.rejects(readFile(actions), { code: 'ENOENT' });
        return;
      }
      if (mode === 'dropdown-query-duplicate') {
        await assert.rejects(select('North'), /unique dropdown item/i);
        assert.equal(await readFile(actions, 'utf8'), 'Q');
        return;
      }
      if (mode === 'dropdown-query-index' || mode === 'dropdown-query-closed') {
        const closed = mode === 'dropdown-query-closed';
        await assert.rejects(select('North'), closed ? /Cannot confirm exact dropdown/ : /Dropdown changed before selection/);
        // The handler records Q then changes the selection itself (L).
        // Only the closed case should have an earlier agent selection.
        assert.equal(await readFile(actions, 'utf8'), closed ? 'LQL' : 'QL');
        return;
      }
      if (mode !== 'dropdown') {
        await assert.rejects(select('North'), /Window set changed/);
        if (mode === 'dropdown-dialog') await assert.rejects(readFile(actions), { code: 'ENOENT' });
        else assert.equal(await readFile(actions, 'utf8'), mode === 'dropdown-query-dialog' ? 'Q' : 'L');
        return;
      }
      await assert.rejects(select('East'), /Multiple dropdown items match/);
      await assert.rejects(select('Nor'), /No exact dropdown item matches/);
      await assert.rejects(readFile(actions), { code: 'ENOENT' });
      await select('North');
      assert.equal(await readFile(actions, 'utf8'), 'L');
      await select('North');
      await session.step('set-check @id:Archive = ON');
      assert.equal(await readFile(actions, 'utf8'), 'LC');
      const after = await session.snapshot(true);
      assert.equal(after.windowToken, original.windowToken);
      assert.equal(after.candidates, 1);
      return;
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
    assert.equal((await session.close(false)).cleanup, 'closed');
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
  // The WPF custom expansion-pattern fixtures require the UIA3 provider.
  for (const backend of ['uia3', 'uia2']) {
    const modes = process.argv.slice(3);
    for (const mode of modes.length
      ? modes
      : [
          'modal',
          'verified-exit',
          'verified-exit-populated',
          'verified-exit-group',
          'verified-exit-no-handoff',
          'verified-exit-handoff',
          'verified-exit-slow',
          'verified-exit-prompt',
          'verified-exit-inline',
          'verified-exit-content',
          'verified-exit-notice',
          'verified-exit-marker-flash',
          'verified-exit-before-close',
          'verified-exit-password',
          'verified-exit-embedded',
          'verified-exit-embedded-flash',
          'verified-exit-launch-warning',
          'verified-exit-launch-thread',
          'verified-exit-signin-warning',
          'verified-exit-signin-helper',
          'verified-exit-signin-inline',
          'verified-exit-signin-rename',
          'verified-exit-signin-direct',
          'verified-exit-masked',
          'verified-exit-signin-virtual',
          'verified-exit-changed',
          'verified-exit-virtual',
          'verified-exit-transient',
          'verified-exit-thread',
          'verified-exit-child',
          'verified-exit-broker',
          'verified-exit-independent',
          'verified-exit-timeout',
          'verified-exit-delayed',
          'verified-exit-preflight',
          'verified-exit-cancel',
          'verified-exit-cancel-probe',
          'verified-exit-wrong-root',
          'verified-exit-expired',
          'verified-exit-remapped',
          'main',
          'mixed-task',
          'uncertain',
          'handoff',
          'wrong-account',
          'crowded',
          'ambiguous',
          'custom',
          'protected-shortcut',
          'grid-shortcut',
          'toolbar-owned',
          'toolbar-catalog',
          'toolbar-detach',
          'toolbar-unowned',
          'toolbar-overflow',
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
          'dropdown',
          'dropdown-focus',
          'dropdown-dialog',
          'dropdown-close-dialog',
          'dropdown-query-dialog',
          'dropdown-query-duplicate',
          'dropdown-query-index',
          'dropdown-query-closed',
          ...(backend === 'uia3' ? ['forms-state', 'toolbar-hidden', 'toolbar-dialog', 'toolbar-title', 'toolbar-deep', 'toolbar-deep-source', 'toolbar-title-menu-open', 'toolbar-open', 'toolbar-group-open', 'toolbar-custom-open', 'toolbar-custom-menu-open', 'toolbar-button-open', 'toolbar-split-open', 'toolbar-custom-closed', 'toolbar-custom-menu-closed', 'toolbar-split-closed', 'toolbar-button-closed', ...unreadableModes, ...inlineMenuModes] : []),
          'stock-tabs',
          'checkpoint',
          'replaced',
          'extra',
        ]) {
      if (backend === 'uia2' && inlineMenuModes.includes(mode)) continue;
      try {
        const recorded = await check(backend, mode, undefined, mode === 'toolbar-hidden');
        if (backend === 'uia3' && ['toolbar-overflow', 'toolbar-unowned'].includes(mode))
          await check(backend, mode, undefined, false, false, true);
        if (mode === 'toolbar-owned') {
          await check(backend, mode, recorded);
          await check(backend, mode, toolbarStep, false, true);
          await check(backend, mode, toolbarStep);
        }
        if (mode === 'toolbar-unowned') await check(backend, mode, ownedStep);
        if (mode === 'toolbar-group-open') await check(backend, mode, undefined, true);
        if (mode === 'toolbar-toolmenu' || mode.startsWith('toolbar-list')) await check(backend, mode, ownedStep);
        if (['toolbar-pane', 'toolbar-group', 'toolbar-toolmenu', 'toolbar-list', 'toolbar-list-overflow'].includes(mode)) {
          await check(backend, mode, undefined, true);
          await check(backend, mode, toolbarStep, true);
        }
        if (['toolbar-dialog', 'toolbar-title', 'toolbar-deep', 'toolbar-custom-closed', 'toolbar-custom-menu-closed', ...unreadableModes, ...inlineMenuModes].includes(mode)) await check(backend, mode, toolbarStep);
        console.log('PASS', backend, mode);
      } catch (error) {
        console.error('FAIL', backend, mode, error.stack);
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
