import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';

const connectionString = process.env.PACK_TEST_DATABASE_URL;
const native = process.platform === 'win32';
const agentPath = process.env.QA_BUDDY_TEST_WINDOWS_AGENT;
const fixturePath = process.env.QA_BUDDY_TEST_WINDOWS_FIXTURE;
test(
  'paired Windows Knowledge inspection, approval, revocation and clean retry',
  {
    skip: !connectionString || (native && !(agentPath && fixturePath)),
    timeout: 150000,
  },
  async (t) => {
    const root = process.cwd();
    const folder = await mkdtemp(join(tmpdir(), 'qa-win-inspect-'));
    const admin = new pg.Client({ connectionString });
    await admin.connect();
    const schema = 'win_' + randomBytes(10).toString('hex');
    await admin.query('CREATE SCHEMA ' + schema);
    const scoped = new URL(connectionString);
    scoped.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = scoped.href;
    process.env.PACK_AUTH_STATE_KEY = randomBytes(32).toString('hex');
    process.chdir(folder);
    t.after(async () => {
      process.chdir(root);
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    });
    const { pairing } = await import('./pairing.mjs');
    const { intelligence } = await import('./intelligence.mjs');
    const { record } = await import('./sessions.mjs');
    const { learn, targets } = await import('./planner.mjs');
    const { db } = await import('./db.mjs');
    t.after(() => db.end());
    const agent = native ? resolve(root, agentPath) : join(folder, 'double.cjs');
    const path = native ? resolve(root, fixturePath) : join(folder, 'mode');
    if (!native) {
      await copyFile(join(root, 'tests/windows/agent-double.cjs'), agent);
      await chmod(agent, 0o700);
    }
    for (const backend of ['uia2', 'uia3']) {
      const id = 'test-' + backend;
      const target = 'app:' + id;
      const listener = createServer().listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const port = listener.address().port;
      await new Promise((done) => listener.close(done));
      const endpoint = 'http://127.0.0.1:' + port;
      const { code } = await pairing('/api/pairing/start', { id, kind: 'windows', endpoint });
      const file = join(folder, id + '.json');
      await writeFile(
        file,
        JSON.stringify([
          {
            id,
            kind: 'windows',
            agent,
            path,
            backend,
            profiles: [{ id: 'sso', method: 'existing', verifyText: 'Verified operator' }],
          },
        ]),
      );
      const runner = spawn(process.execPath, [join(root, 'apps/runner/server.mjs')], {
        env: {
          ...process.env,
          PACK_APPS_FILE: file,
          PACK_RUNNER_PORT: String(port),
          PACK_RUNNER_SERVER: '',
          PACK_RUNNER_TOKEN: randomUUID(),
          PACK_RUNNER_PAIR_CODE: code,
          QA_BUDDY_DESKTOP_ALLOWLIST: resolve(path, '..'),
          QA_BUDDY_FIXTURE_MODE: 'modal',
          QA_BUDDY_WINDOWS_HANDOFF_MS: '3500',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      try {
        await once(runner.stdout, 'data');
        await pairing('/api/pairing/finish', { code });
        const draft = async (target, docs) =>
          (await learn({ target, docs, agent: 'Local', mode: 'standard', source: 'docs' })).script;
        const verified = 'submit @id:SearchButton -> @id:ResultsPanel | see Results loaded';
        assert.equal(await draft(target, verified), verified);
        assert.equal(await draft(target, 'Submit the form'), 'see Submit the form');
        assert.equal(await draft(targets[0], 'submit Button -> Panel'), 'see submit Button -> Panel');
        const send = (action, details = {}) => intelligence({ target, action, ...details });
        const inspect = async (mode, discoveryId = randomUUID()) => {
          if (!native) await writeFile(path, mode);
          return (await send('inventory', { sandbox: true, discoveryId })).preview;
        };
        for (const mode of ['noisy', 'rename']) {
          const preview = await inspect(mode);
          assert.equal(preview.diagnostic.backend, backend);
          assert.equal(preview.diagnostic.cleanup, 'closed');
          assert.equal(preview.recognized, mode === 'rename');
          assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|Secret field|Splash|decoy/);
          assert.equal(preview.map.edges.length, 0);
          assert(
            preview.map.screens[0].controls.some((c) => c.selector === (native ? '@id:Cancel' : '@id:Open')),
          );
          const before = await send('report');
          if (mode === 'noisy') assert.equal(before.scan, undefined);
          const accepted = await send('acceptScan', { receipt: preview.receipt, confirm: true });
          assert.equal(accepted.scan.screens.length, 1);
          await assert.rejects(send('acceptScan', { receipt: preview.receipt, confirm: true }), /expired/);
        }
        for (const scan of (await send('report')).inventories) await send('retireScan', { scanId: scan.id });
        assert.equal((await send('report')).scan, undefined);
        if (native) continue;
        await writeFile(path, 'form');
        const { session } = await import('./sessions.mjs');
        const { beginTask, advanceTask } = await import('./goal-task.mjs');
        const driver = await session(target, 'supervised');
        try {
          const steps = [];
          const task = beginTask({ goal: 'Add a city', sandbox: true, data: 'City = Testville',
            destination: 'Review', expected: 'Created' });
          const advance = (approval) => advanceTask({
            driver: { ...driver, screenshot: async () => Buffer.from('empty') },
            task, steps, kind: 'windows', observe() {}, approval,
            interpret: async (request) => {
              assert.doesNotMatch(JSON.stringify(request), /Testville|Grid|PRIVATE/);
              if (!steps.length) return { action: 'fill', field: 'City', selector: '@id:city', answer: 'City' };
              assert.deepEqual(request.task.retained, ['City']);
              assert.equal(request.image, null);
              return { action: 'click', selector: '@id:review', answer: 'Review' };
            },
          });
          for (const action of ['Fill', 'Click']) {
            const proposal = await advance();
            assert.equal(proposal.status, 'approval', proposal.guidance);
            assert.ok(proposal.label.startsWith(action));
            const applied = await advance(proposal.approval);
            assert.equal(applied.status, 'running', applied.guidance);
          }
          assert.equal((await driver.snapshot(true)).taskStamp, 'c'.repeat(64));
          assert.deepEqual(steps, ['fill @id:city = Testville', 'click @id:review']);
        } finally {
          await driver.close();
        }
        for (const [mode, reason] of [
          ['corrupt', /invalid JSON.*inspect #3/],
          ['unclean', /Incomplete Windows response/],
        ]) {
          await assert.rejects(inspect(mode), (error) => {
            assert.match(error.message, reason);
            assert.doesNotMatch(error.message, /PRIVATE/);
            return true;
          });
          assert.equal((await send('report')).scan, undefined);
        }
        for (const mode of ['slow', 'ambiguous']) {
          const discoveryId = randomUUID();
          const pending = inspect(mode, discoveryId);
          const outcome = mode === 'slow' ? assert.rejects(pending, /stopped.*closed/) : pending;
          let state;
          for (let i = 0; i < 100 && !state?.backend; i++) {
            await wait(25);
            state = await send('discovery', { discoveryId }).catch(() => null);
          }
          assert.equal(state.backend, backend);
          if (mode === 'slow') await send('discovery', { discoveryId, stop: true });
          else {
            assert.equal(state.choices.length, 2);
            await assert.rejects(send('discovery', { discoveryId, choice: 3 }), /offered/);
            await send('discovery', { discoveryId, choice: 1 });
          }
          const preview = await outcome;
          if (preview) await send('acceptScan', { receipt: preview.receipt, confirm: true });
        }
        const changed = await inspect('drift');
        assert.deepEqual(changed.drift, { removed: ['Open'], added: ['New'] });
        await send('discardScan', { receipt: changed.receipt });
        assert.equal((await send('report')).scan.sessions, 1);
        const partial = await inspect('partial');
        assert.match(JSON.stringify(partial.map.boundaries), /Partial coverage/);
        const start = () =>
          record('start', { target, sandbox: true, learnPath: true, discoveryId: randomUUID() });
        await writeFile(path, 'handoff');
        const signedIn = await record('start', { target, profiles: ['sso'] });
        assert.deepEqual((await record('lookup', { id: signedIn.id, name: '@id:Open' })).patterns, [
          'Invoke',
        ]);
        assert.equal(signedIn.image, null);
        assert.doesNotMatch(JSON.stringify(signedIn), /Verified operator/);
        const transition = await record('step', { id: signedIn.id, step: 'click @id:Open' });
        assert(transition.paused);
        assert.deepEqual(transition.steps, ['click @id:Open']);
        const restored = await record('step', { id: signedIn.id, step: 'snapshot' });
        assert.equal(restored.controls[0].selector, '@id:Cancel');
        assert.equal(restored.image, null);
        await assert.rejects(
          record('step', { id: signedIn.id, step: 'click @id:Cancel' }),
          (error) => error.authRequired === true && !error.message.includes('Verified operator'),
        );
        await assert.rejects(record('step', { id: signedIn.id, step: 'snapshot' }), /Recording expired/);
        for (const [mode, reason, status] of [
          ['blocked-result', 'intermediateHidden', 'observed'],
          ['unowned-result', 'intermediateOwnerAbsent', 'unknown'],
          ['other-owner-result', 'intermediateOwnerDifferent', 'unknown'],
          ['expired-result', 'expired', 'observed'],
        ]) {
          await writeFile(path, mode);
          const { id } = await record('start', { target, profiles: ['sso'] });
          await assert.rejects(
            record('step', { id, step: 'submit @id:SearchButton -> @id:ResultsPanel' }),
            (error) =>
              error.destinationStatus === status &&
              error.identityReason === reason &&
              error.message.includes(
                status === 'unknown' ? 'could not be assessed' : 'destination was observed',
              ) &&
              !error.message.includes('PRIVATE'),
          );
          if (mode !== 'expired-result') {
            const stopped = await record('stop', { id });
            assert.equal(stopped.script, '');
          } else await assert.rejects(record('step', { id, step: 'snapshot' }), /Recording expired/);
        }
        await writeFile(path, 'multi');
        const protectedDriver = await session(target, 'supervised', false, 'sso');
        try {
          await assert.rejects(protectedDriver.step('shortcut F6 -> Finder',
            { shortcutStamp: 'a'.repeat(64), binding: '' }), /Shortcut evidence unavailable/);
          assert.equal((await protectedDriver.snapshot(true)).windowToken, '1');
        } finally { await protectedDriver.close(); }
        const switched = await record('start', { target, profiles: ['sso'] });
        const choose = (action, fields) => record(action, { id: switched.id, ...fields });
        const pendingSwitch = await choose('step', { step: 'shortcut F8 -> @id:OrdersPanel' });
        assert(pendingSwitch.paused && !pendingSwitch.steps.length);
        const list = await choose('windows');
        assert.deepEqual(list.choices, [
          { number: 1, active: false },
          { number: 2, active: true },
        ]);
        assert.doesNotMatch(JSON.stringify(list), /PRIVATE|Verified operator/);
        await assert.rejects(choose('selectWindow', { choice: 99 }), /choose a number/);
        assert((await choose('selectWindow', { choice: 1 })).paused);
        await choose('windows');
        await assert.rejects(choose('selectWindow', { choice: 2 }), /choose a number/);
        const destination = await choose('selectWindow', { choice: 4 });
        assert.equal(destination.controls[0].selector, '@id:Cancel');
        assert.equal(destination.image, null);
        assert.deepEqual(destination.steps, []);
        await choose('stop');
        await writeFile(path, 'guest-unowned');
        const guest = await start();
        const manual = (action, fields) => record(action, { id: guest.id, ...fields });
        const shortcut = 'shortcut F6 -> Finder';
        const uncertain = await manual('step', { step: shortcut });
        assert(uncertain.paused && !uncertain.steps.length && !uncertain.learning);
        assert.match(uncertain.text, /Choose a window.*shortcut will not be repeated/);
        await assert.rejects(manual('step', { step: shortcut }), /Refresh controls/);
        const windows = await manual('windows');
        const inspected = await manual('selectWindow', { choice: windows.choices.find(c => c.active).number });
        assert.equal(inspected.controls[0].selector, '@id:Cancel');
        assert.deepEqual(inspected.steps, []);
        await manual('stop');
        await writeFile(path, 'badselection');
        const rejected = await record('start', { target, profiles: ['sso'] });
        await record('windows', { id: rejected.id });
        await assert.rejects(
          record('selectWindow', { id: rejected.id, choice: 2 }),
          (e) =>
            e.authRequired &&
            e.identityReason === 'ownerThread' &&
            e.message.includes('different UI thread') &&
            !e.message.includes('Verified operator'),
        );
        await assert.rejects(record('step', { id: rejected.id, step: 'snapshot' }), /Recording expired/);
        await writeFile(path, 'focus');
        const focus = await start();
        const paused = await record('step', { id: focus.id, step: 'click @id:Open' });
        assert(paused.paused && !paused.learning);
        assert.match(paused.text, /Last completed step 1/);
        await assert.rejects(record('step', { id: focus.id, step: 'click @id:Open' }), /Refresh controls/);
        const refreshed = await record('step', { id: focus.id, step: 'snapshot' });
        assert.deepEqual(refreshed.steps, ['click @id:Open']);
        assert.equal(refreshed.controls[0].selector, '@id:Cancel');
        await record('stop', { id: focus.id });
        await writeFile(path, 'crowded');
        const busy = await start();
        const inspectControl = (name) => record('lookup', { id: busy.id, name });
        assert.deepEqual(await inspectControl('Outside'), {
          controlType: 'Button',
          enabled: true,
          patterns: ['Invoke'],
        });
        await assert.rejects(inspectControl('Other'), /unique visible/);
        const perform = (step) => record('step', { id: busy.id, step });
        assert.deepEqual((await perform('snapshot')).steps, []);
        await perform('available @id:Outside');
        await perform('see Off-list text');
        assert.equal((await perform('click @id:Outside')).controls[0].selector, '@id:Cancel');
        const confirmed = await perform('shortcut F8 -> @id:ResultsPanel');
        assert.deepEqual(confirmed.scanTiming, { scans: 2, scanMs: 6000 });
        assert.equal(confirmed.guidance, undefined);
        await perform('activate-fill @id:SearchInput = QA123');
        await perform('submit @id:SearchButton -> @id:ResultsPanel');
        await assert.rejects(perform('absent Off-list text'), /Text is present/);
        await record('stop', { id: busy.id });
        await writeFile(path, 'noisy');
        const first = await start();
        assert.equal(first.image, null);
        for (const command of ['Open', 'Cancel'])
          await record('step', { id: first.id, step: 'click @id:' + command });
        const plan = await record('stop', { id: first.id, publish: true });
        assert.deepEqual(
          plan.inventory.edges.map((e) => e.label),
          ['@id:Open', '@id:Cancel'],
        );
        assert.doesNotMatch(JSON.stringify(plan), /PRIVATE/);
        const bad = await start();
        await assert.rejects(record('step', { id: bad.id, step: 'click missing' }));
        assert.equal((await record('stop', { id: bad.id, publish: true })).inventory, undefined);
      } finally {
        runner.kill();
        await once(runner, 'close').catch(() => {});
      }
    }
  },
);
