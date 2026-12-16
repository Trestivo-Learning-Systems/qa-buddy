// Run on an unlocked test desktop with the published helper and disposable fixture.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../../apps/runner/engine.mjs';

const path = resolve(process.argv[2]);
const scratch = await mkdtemp(join(tmpdir(), 'runner-transitions-'));
process.env.QA_BUDDY_DESKTOP_ALLOWLIST = dirname(path);
process.env.QA_BUDDY_DESKTOP_ARTIFACTS = scratch;
const profiles = [{ id: 'operator', method: 'existing', verifyText: 'Verified operator' }];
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
  process.env.QA_BUDDY_FIXTURE_MODE = mode;
  process.env.QA_BUDDY_FIXTURE_ACTIONS = actions;
  const app = { id: 'fixture', kind: 'windows', path, backend, profiles };
  const auth = ['handoff', 'wrong-account', 'crowded'].includes(mode);
  process.env.QA_BUDDY_WINDOWS_HANDOFF_MS = '7500';
  if (mode === 'wrong-account') {
    await assert.rejects(openSession(app, { profile: 'operator' }), (e) => e.authRequired === true);
    return;
  }
  if (mode === 'ambiguous') {
    await assert.rejects(openSession(app), /Multiple eligible windows/);
    return;
  }
  const session = await openSession(app, auth ? { profile: 'operator' } : {});
  try {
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
try {
  for (const backend of ['uia3', 'uia2']) {
    const modes = process.argv.slice(3);
    for (const mode of modes.length
      ? modes
      : ['modal', 'main', 'uncertain', 'handoff', 'wrong-account', 'crowded', 'ambiguous']) {
      try {
        await check(backend, mode);
        console.log('PASS', backend, mode);
      } catch (error) {
        console.error('FAIL', backend, mode, error.message);
        process.exitCode = 1;
      }
    }
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
