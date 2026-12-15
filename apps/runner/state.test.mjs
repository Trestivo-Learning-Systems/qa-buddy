import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { staff } from '../demo-app/staff.mjs';
import { prepareAuthentication, captureInteractive, forgetProfile } from './auth.mjs';
import { openSession } from './engine.mjs';

test('interactive capture replays a protected session and rejects wrong app, wrong key and forgotten state', async (t) => {
  const cwd = process.cwd();
  const root = await mkdtemp(join(tmpdir(), 'buddy-state-'));
  const server = createServer(staff).listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.chdir(root);
  t.after(async () => {
    server.close();
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
  });
  const key = randomBytes(32).toString('hex');
  process.env.PACK_AUTH_STATE_KEY = key;
  const app = {
    id: 'demo',
    kind: 'web',
    path: 'http://127.0.0.1:' + server.address().port + '/staff',
    profiles: [{ id: 'operator', method: 'interactive', verifyText: 'Reader account' }],
  };
  const profile = 'operator';
  const auth = await prepareAuthentication(app, profile, true);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(app.path);
  const pending = captureInteractive(page, auth);
  await page.getByLabel('Account').fill('reader');
  await page.getByLabel('Password').fill('coffee');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await pending;
  const cookie = (await page.context().cookies()).find((c) => c.name === 'staff');
  const files = await readdir('data/auth-state', { recursive: true });
  const path = files.find((name) => name.endsWith('.enc'));
  assert(!(await readFile(join('data/auth-state', path), 'utf8')).includes(cookie.value));
  const session = await openSession(app, { profile });
  try {
    await session.step('see Reader account');
  } finally {
    await session.close();
  }
  const blocked = (e) => e.authRequired === true;
  await assert.rejects(prepareAuthentication({ ...app, id: 'other' }, profile), blocked);
  process.env.PACK_AUTH_STATE_KEY = randomBytes(32).toString('hex');
  await assert.rejects(prepareAuthentication(app, profile), blocked);
  process.env.PACK_AUTH_STATE_KEY = key;
  await forgetProfile(app, profile);
  await assert.rejects(prepareAuthentication(app, profile), blocked);
});
