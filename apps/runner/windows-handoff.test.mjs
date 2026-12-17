import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthenticationRequired, windowsIdentityMessage } from './auth.mjs';
import { waitForWindowsIdentity } from './engine.mjs';

test('only fixed identity diagnostic codes can reach a protected session', () => {
  for (const code of [
    'expired',
    'missing',
    'ambiguous',
    'ownerMissing',
    'ownerExpired',
    'ownerThread',
    'ownerProcess',
    'ownerState',
    'ownerChanged',
    'ownerLink',
    'ownerHidden',
    'ownerAbsent',
    'ownerDifferent',
    'rootHidden',
    'rootMinimized',
    'intermediateOwnerAbsent',
    'intermediateOwnerDifferent',
    'intermediateHidden',
    'intermediateMinimized',
  ])
    assert(windowsIdentityMessage(code));
  for (const raw of ['PRIVATE user', 'constructor', '__proto__', 'https://example.test', null])
    assert.equal(windowsIdentityMessage(raw), undefined);
});

test('a browser handoff loses focus and invalidates the earlier window marker', async () => {
  const windows = ['1', null, '2', 'gone', 'rebuilding', '3', '3', '3', '3'];
  let checks = 0;
  await waitForWindowsIdentity(
    async () => {
      const windowToken = windows.shift();
      if (windowToken === 'gone') throw Error('Window ownership changed. Take a fresh snapshot.');
      if (windowToken === 'rebuilding')
        throw Error('Windows automation failed. Check the interactive session and refresh.');
      if (!windowToken) throw Error('Focus the approved window and take a fresh snapshot.');
      return { candidates: 1, windowToken };
    },
    async () => {
      if (++checks === 4) throw new AuthenticationRequired();
    },
    5000,
  );
  assert.equal(checks, 6);
  assert.equal(windows.length, 0);
});

test('persistent accessibility failures stop with the original diagnostic', async () => {
  let attempts = 0;
  await assert.rejects(
    waitForWindowsIdentity(
      () => {
        attempts++;
        throw Error('Windows automation failed. Check the interactive session and refresh.');
      },
      () => assert.fail(),
      5000,
    ),
    /Windows automation failed/,
  );
  assert.equal(attempts, 4);
});

test('process exit and ambiguous ownership fail without waiting or trying another window', async () => {
  for (const snapshot of [
    () => {
      throw Error('Process exited');
    },
    () => ({ candidates: 2, windowToken: '1' }),
    () => ({ candidates: 1 }),
  ]) {
    await assert.rejects(
      waitForWindowsIdentity(snapshot, () => assert.fail(), 5000),
      /Process exited|one owned/,
    );
  }
});

test('missing marker times out without leaking snapshot contents', async () => {
  await assert.rejects(
    waitForWindowsIdentity(
      () => ({ candidates: 1, windowToken: '1' }),
      () => {
        throw new AuthenticationRequired('private sentinel');
      },
      50,
    ),
    (error) => error.authRequired && !error.message.includes('sentinel'),
  );
});
