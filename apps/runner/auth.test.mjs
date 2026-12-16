import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import playwright from 'playwright';
import { staff } from '../demo-app/staff.mjs';
import { openSession } from './engine.mjs';
import {
  AuthenticationRequired,
  captureInteractive,
  prepareAuthentication,
  restoreSessionStorage,
  signIn,
} from './auth.mjs';

const { chromium } = playwright;

test('password authentication validates a role and redacts invalid credential errors', async (t) => {
  const originalDirectory = process.cwd();
  const folder = await mkdtemp(join(tmpdir(), 'qa-buddy-auth-'));
  const password = 'not-for-output-47';
  const username = 'admin-fixture';
  process.chdir(folder);
  process.env.PACK_AUTH_FIXTURE_USER = username;
  process.env.PACK_AUTH_FIXTURE_PASSWORD = password;
  const server = createServer(async (req, res) => {
    const body = await new Promise((resolve) => {
      let value = '';
      req.on('data', (chunk) => (value += chunk));
      req.on('end', () => resolve(value));
    });
    const signedIn = req.headers.cookie === 'qa-auth=ok';
    if (req.method === 'POST' && req.url === '/login') {
      const fields = new URLSearchParams(body);
      if (fields.get('user') === username && fields.get('password') === password) {
        res.writeHead(302, { 'set-cookie': 'qa-auth=ok; Path=/; HttpOnly', location: '/' });
        return res.end();
      }
    }
    res.setHeader('content-type', 'text/html');
    res.end(
      signedIn
        ? '<h1>Administrator</h1><button>Delete test record</button>'
        : '<h1>Sign in</h1><form method="post" action="/login"><label>User<input name="user"></label><label>Password<input type="password" name="password"></label><button>Continue</button></form>',
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const app = {
    kind: 'web',
    path: `http://127.0.0.1:${server.address().port}/`,
    profiles: [
      {
        id: 'administrator',
        label: 'Administrator fixture',
        method: 'password',
        usernameEnv: 'PACK_AUTH_FIXTURE_USER',
        passwordEnv: 'PACK_AUTH_FIXTURE_PASSWORD',
        usernameLabel: 'User',
        passwordLabel: 'Password',
        submitLabel: 'Continue',
        verifyText: 'Administrator',
        expiredText: 'Sign in',
      },
    ],
  };
  const profile = app.profiles[0];
  t.after(async () => {
    process.chdir(originalDirectory);
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
    delete process.env.PACK_AUTH_FIXTURE_USER;
    delete process.env.PACK_AUTH_FIXTURE_PASSWORD;
  });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const auth = await prepareAuthentication(app, profile.id);
  const page = await (await browser.newContext(auth.context)).newPage();
  await page.goto(app.path);
  await signIn(page, auth);
  assert.match(await page.locator('body').innerText(), /Administrator/);

  const wrong = { ...app, profiles: [{ ...profile, passwordEnv: 'PACK_AUTH_FIXTURE_BAD' }] };
  process.env.PACK_AUTH_FIXTURE_BAD = 'incorrect-login-value';
  const bad = await prepareAuthentication(wrong, profile.id);
  const badPage = await (await browser.newContext(bad.context)).newPage();
  await badPage.goto(app.path);
  await assert.rejects(
    () => signIn(badPage, bad),
    (error) =>
      error instanceof AuthenticationRequired &&
      !error.message.includes(password) &&
      !error.message.includes('incorrect-login-value'),
  );
  delete process.env.PACK_AUTH_FIXTURE_BAD;

  await assert.rejects(
    () => prepareAuthentication(app, 'technician'),
    (error) => error instanceof AuthenticationRequired && !error.message.includes(password),
  );
});

test('role-specific authenticated plans isolate manager and reader access, then stop on expiry', async (t) => {
  const server = createServer(staff).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const oldPort = process.env.APP_PORT;
  process.env.APP_PORT = String(server.address().port);
  // The fixture's API modules deliberately read their configured target at import time.
  const { execute } = await import(`../api/planner.mjs?staff-auth=${Date.now()}`);
  t.after(() => {
    if (oldPort === undefined) delete process.env.APP_PORT;
    else process.env.APP_PORT = oldPort;
    server.close();
  });
  const plan = [
    'as manager: available Manage team | see Manager account',
    'as reader: absent Manage team | see Reader account',
  ].join('\n');
  const results = await execute({
    script: plan,
    mode: 'standard',
    target: 'app:staff-demo',
    profiles: ['manager', 'reader'],
  });
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((result) => result.project).sort(), [
    'standard · manager',
    'standard · reader',
  ]);
  assert(results.every((result) => !result.error && !result.artifacts.length));

  await assert.rejects(
    () =>
      execute({
        script: 'as manager: click Sign out | see Staff sign-in',
        mode: 'standard',
        target: 'app:staff-demo',
        profiles: ['manager'],
      }),
    (error) => error?.authRequired === true && !/coffee/.test(error.message),
  );
});

test('recognizes an explicit second-factor prompt without reading a code', async (t) => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<h1>Verify your sign-in</h1><label>Verification code<input autocomplete="one-time-code"></label>',
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  process.env.PACK_AUTH_MFA_USER = 'fixture-user';
  process.env.PACK_AUTH_MFA_PASSWORD = 'fixture-password';
  const app = {
    id: 'mfa-fixture',
    kind: 'web',
    path: `http://127.0.0.1:${server.address().port}/`,
    profiles: [
      {
        id: 'reviewer',
        method: 'password',
        mfa: true,
        usernameEnv: 'PACK_AUTH_MFA_USER',
        passwordEnv: 'PACK_AUTH_MFA_PASSWORD',
        usernameLabel: 'User',
        passwordLabel: 'Password',
        submitLabel: 'Continue',
        verifyText: 'Reviewer account',
      },
    ],
  };
  const auth = await prepareAuthentication(app, 'reviewer', true);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(app.path);
  await assert.rejects(
    () => signIn(page, auth),
    (error) =>
      error instanceof AuthenticationRequired &&
      error.challenge === 'code' &&
      !error.message.includes('fixture-password'),
  );
});

test('prompt categories distinguish a key request from ordinary application text', async (t) => {
  const { challengeKind } = await import('./auth.mjs');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<input hidden autocomplete="one-time-code"><button>Manage passkeys</button><p>Enter promo code</p>',
  );
  assert.equal(await challengeKind(page), null);
  await page.setContent('<h1>Touch your security key</h1>');
  assert.equal(await challengeKind(page), 'key');
  await page.setContent('<h1>Check your phone and approve the sign-in</h1>');
  assert.equal(await challengeKind(page), 'push');
});

test('explicitly allowed target sessionStorage replays once and stays inside the target origin', async (t) => {
  const originalDirectory = process.cwd();
  const folder = await mkdtemp(join(tmpdir(), 'qa-buddy-session-storage-'));
  const appServer = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><main id="app"></main><script>
      const app = document.querySelector('#app');
      const render = () => {
        if (sessionStorage.getItem('spa-session') === 'synthetic-session')
          app.innerHTML = '<h1>Synthetic spa owner</h1><button id="signout">Sign out</button>';
        else app.innerHTML = '<h1>Sign in</h1><button id="signin">Sign in</button>';
        document.querySelector('#signin')?.addEventListener('click', () => { sessionStorage.setItem('spa-session', 'synthetic-session'); render(); });
        document.querySelector('#signout')?.addEventListener('click', () => { sessionStorage.clear(); render(); });
      }; render();
    </script>`);
  }).listen(0, '127.0.0.1');
  const otherServer = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<h1>Unrelated origin</h1>');
  }).listen(0, '127.0.0.1');
  await Promise.all([once(appServer, 'listening'), once(otherServer, 'listening')]);
  const origin = `http://127.0.0.1:${appServer.address().port}`;
  const originalOrigins = process.env.PACK_AUTH_SESSION_ORIGINS;
  const originalKey = process.env.PACK_AUTH_STATE_KEY;
  process.chdir(folder);
  process.env.PACK_AUTH_SESSION_ORIGINS = origin;
  process.env.PACK_AUTH_STATE_KEY = randomBytes(32).toString('hex');
  t.after(async () => {
    process.chdir(originalDirectory);
    await Promise.all([new Promise((done) => appServer.close(done)), new Promise((done) => otherServer.close(done))]);
    await rm(folder, { recursive: true, force: true });
    if (originalOrigins === undefined) delete process.env.PACK_AUTH_SESSION_ORIGINS;
    else process.env.PACK_AUTH_SESSION_ORIGINS = originalOrigins;
    if (originalKey === undefined) delete process.env.PACK_AUTH_STATE_KEY;
    else process.env.PACK_AUTH_STATE_KEY = originalKey;
  });
  const app = {
    id: 'synthetic-spa',
    kind: 'web',
    path: origin + '/',
    profiles: [{ id: 'owner', method: 'interactive', verifyText: 'Synthetic spa owner' }],
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const capture = await prepareAuthentication(app, 'owner', true);
  const capturePage = await browser.newPage();
  await capturePage.goto(app.path);
  const pending = captureInteractive(capturePage, capture);
  await capturePage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await pending;
  const encrypted = await readFile(join('data/auth-state', 'synthetic-spa~owner.json.enc'), 'utf8');
  assert(!encrypted.includes('synthetic-session'));

  const driver = await openSession(app, { profile: 'owner' });
  try {
    await driver.step('see Synthetic spa owner');
  } finally {
    await driver.close();
  }

  const replay = await prepareAuthentication(app, 'owner');
  const context = await browser.newContext(replay.context);
  const page = await context.newPage();
  const restore = await restoreSessionStorage(page, replay);
  await page.goto(app.path);
  await restore?.dispose();
  await page.getByText('Synthetic spa owner', { exact: true }).waitFor();
  await page.goto(`http://127.0.0.1:${otherServer.address().port}/`);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('spa-session')), null);

  await page.goto(app.path);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('spa-session')), null);
  await context.close();
});
