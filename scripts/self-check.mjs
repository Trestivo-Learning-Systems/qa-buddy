// Exercise the released HTTP paths, independent QA Buddy processes and a real browser runner.
// Only random test schemas are created. Never copy the developer's settings or test libraries.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { PNG } from 'pngjs';
import { installFile, lockfileHash, writeInstallState } from './local-launcher.mjs';
import { issueOwnerCode } from '../apps/api/owner-recovery.mjs';
import { ZipWriter, Uint8ArrayWriter, TextReader } from '@zip.js/zip.js';
import { chromium } from 'playwright';

const url =
  process.env.PACK_TEST_DATABASE_URL ||
  (process.env.PACK_DB_PASSWORD &&
    'postgresql://pack:' + encodeURIComponent(process.env.PACK_DB_PASSWORD) + '@127.0.0.1:55475/pack');
assert(url, 'Provide a PACK_TEST_DATABASE_URL or prepare the local database with npm run db:up.');
const conn = new URL(url);
assert(['localhost', '127.0.0.1', '[::1]'].includes(conn.hostname), 'Use a local PostgreSQL test database.');
const db = new pg.Client({ connectionString: url });
await db.connect();
const root = await realpath(await mkdtemp(join(tmpdir(), 'qa-buddy-self-')));
const children = new Set(),
  schemas = [];
const newSecret = () => randomBytes(32).toString('hex');
const imageBytes = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([36, 95, 88, 255]) });
const imageHash = createHash('sha256').update(imageBytes).digest('hex');
async function sampleEvidence(site) {
  const shot = randomUUID() + '.png';
  const dir = join(site.cwd, 'data', 'evidence');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, shot), imageBytes);
  return shot;
}
const runtime = Object.fromEntries(
  [
    'PATH',
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'TEMP',
    'TMP',
    'TMPDIR',
    'PLAYWRIGHT_BROWSERS_PATH',
    'CFFIXED_USER_HOME',
  ]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);
const origin = (port) => 'http://127.0.0.1:' + port;
async function port() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const value = String(server.address().port);
  await new Promise((done) => server.close(done));
  return value;
}
async function stack(name) {
  const cwd = join(root, name);
  const schema = 'self_' + randomUUID().replaceAll('-', '');
  await db.query('CREATE SCHEMA ' + schema);
  schemas.push(schema);
  const database = new URL(url);
  database.searchParams.set('options', '-c search_path=' + schema);
  const env = {
    ...runtime,
    DATABASE_URL: database.href,
    PACK_AUTH_STATE_KEY: newSecret(),
    API_PORT: await port(),
    APP_PORT: await port(),
    DASHBOARD_PORT: await port(),
    QA_BUDDY_NO_OPEN: '1',
  };
  await mkdir(join(cwd, 'data'), { recursive: true });
  await mkdir(join(cwd, 'artifacts'));
  for (const path of ['apps', 'scripts', 'node_modules', 'artifacts/downloads']) {
    if (existsSync(path)) await symlink(resolve(path), join(cwd, path), 'junction');
  }
  await copyFile('package.json', join(cwd, 'package.json'));
  // Fixtures reuse this checkout's already installed dependencies.
  await copyFile('package-lock.json', join(cwd, 'package-lock.json'));
  writeInstallState(join(cwd, installFile), lockfileHash());
  await writeFile(join(cwd, '.env'), `PACK_AUTH_STATE_KEY=${env.PACK_AUTH_STATE_KEY}\n`, {
    mode: 0o600,
  });
  await writeFile(join(cwd, 'data/apps.json'), '[]');
  return { cwd, env, base: origin(env.DASHBOARD_PORT) };
}
function launch({ cwd, env }, ...args) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
  children.add(child);
  child.stdout.on('data', (chunk) => {
    if (process.env.QA_BUDDY_VERBOSE) process.stdout.write(chunk);
  });
  child.done = once(child, 'exit').then(([code]) => {
    children.delete(child);
    return code;
  });
  return child;
}
async function stop(child) {
  if (children.has(child)) {
    child.kill('SIGTERM');
    await child.done;
  }
}
async function ready(base, child) {
  for (let i = 0; i < 150; i++) {
    assert(children.has(child), 'Service exited during startup.');
    const response = await fetch(base + '/api/health', { signal: AbortSignal.timeout(900) }).catch(
      () => null,
    );
    if (response?.ok && (await response.json()).ok) return;
    await wait(100);
  }
  throw Error('Test service failed to start.');
}
async function call(stack, path, input, expected = 200, authorization = stack.auth) {
  const response = await fetch(stack.base + '/api/' + path, {
    method: input === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization ? { authorization } : stack.cookie ? { cookie: stack.cookie } : {}),
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, path + ' returned ' + response.status + ' ' + (result.error || ''));
  return result;
}
async function downloads(site) {
  for (const [os, arch] of [
    ['windows', 'x64'],
    ['macos', 'arm64'],
  ]) {
    if (!existsSync('artifacts/downloads/qa-buddy-' + os + '-' + arch + '.zip')) continue;
    const info = await call(site, 'downloads/' + os);
    const result = await fetch(site.base + '/api/downloads/' + os + '.zip', {
      headers: { cookie: site.cookie },
    });
    assert.equal(result.status, 200);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of result.body) {
      hash.update(chunk);
      size += chunk.length;
    }
    assert.equal(size, info.bytes);
    assert.equal(hash.digest('hex'), info.sha256);
    console.log('Verified dashboard download', info.name, size, 'bytes');
  }
}
const starter = { username: 'admin', password: 'QA-Buddy-Setup!' };
async function login(site, firstRun = false) {
  const credentials = (site.credentials ||= { username: 'qa-owner', password: newSecret() });
  const signIn = async (action, data) => {
    const result = await fetch(site.base + '/api/account/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(site.cookie ? { cookie: site.cookie } : {}) },
      body: JSON.stringify(data),
    });
    assert.equal(result.status, 200);
    site.cookie = result.headers.get('set-cookie').split(';')[0];
    return result.json();
  };
  if (firstRun) {
    assert((await signIn('login', starter)).changeRequired);
    await call(site, 'studio', undefined, 401);
    await call(site, 'account/activate', { ...credentials, username: 'admin' }, 400);
    await call(site, 'account/activate', { ...credentials, password: starter.password }, 400);
    assert((await signIn('activate', credentials)).signedIn);
  } else assert((await signIn('login', credentials)).signedIn);
  await call(site, 'account/login', starter, 401);
}
async function resetOwner(site, page) {
  const password = newSecret();
  const client = new pg.Client({ connectionString: site.env.DATABASE_URL });
  await client.connect();
  try {
    const issue = () => issueOwnerCode(client, site.env);
    const stale = await issue();
    const expired = await issue();
    const reset = (code, status) => call(site, 'account/recover', { code, password }, status);
    await reset(stale.code, 403);
    await client.query("UPDATE local_owner SET recovery_until=now()-interval '1 second'");
    await reset(expired.code, 403);
    const ticket = await issue();
    assert.equal(ticket.username, site.credentials.username);
    await call(site, 'account/recover', { code: ticket.code, password: site.credentials.password }, 400);
    await call(site, 'account/recover', { code: ticket.code, password: 'short' }, 400);
    await login(site);
    const previous = { ...site.credentials };
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await page.setViewportSize({ width: 360, height: 780 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByLabel('Recovery code').fill(ticket.code);
    await page.getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm new password').fill(password);
    await page.getByRole('button', { name: 'Reset password and sign out all sessions' }).click();
    await page.getByText(/Password changed/).waitFor();
    await call(site, 'studio', undefined, 401);
    await call(site, 'account/login', previous, 401);
    await reset(ticket.code, 403);
    assert.equal((await call(site, 'account')).firstRun, false);
    site.credentials.password = password;
    await page.getByLabel('Username', { exact: true }).fill(ticket.username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('#maintenanceBackup').waitFor();
    await login(site);
    console.log('Verified owner recovery, expiry, replacement, session revocation and one-time use.');
  } finally {
    await client.end();
  }
}
async function changeOwner(site, campaignId) {
  const records = () =>
    Promise.all(['library', 'runs', 'campaigns/' + campaignId].map((path) => call(site, path)));
  const before = await records();
  const previous = site.credentials;
  const next = { username: 'updated-owner', password: newSecret() };
  const client = new pg.Client({ connectionString: site.env.DATABASE_URL });
  await client.connect();
  const ticket = await issueOwnerCode(client, site.env).finally(() => client.end());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  page.setDefaultTimeout(12000);
  await page.goto(site.base);
  const change = page.getByRole('button', { name: 'Change username and password' });
  await change.click();
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await change.click();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByLabel('Current username').fill(previous.username);
  await page.getByLabel('Current password').fill(newSecret());
  await page.getByLabel('New username').fill(next.username);
  await page.getByLabel('New password', { exact: true }).fill(next.password);
  await page.getByLabel('Confirm new password').fill(newSecret());
  const save = page.getByRole('button', { name: 'Save and sign in' });
  await save.click();
  await page.getByText(/passwords don’t match/).waitFor();
  await page.getByLabel('Confirm new password').fill(next.password);
  await save.click();
  await page.getByText('Incorrect username or password.').waitFor();
  await page.getByLabel('Current password').fill(previous.password);
  await save.click();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  assert.equal((await page.request.get(site.base + '/api/studio')).status(), 200);
  await page.close();
  await call(site, 'studio', undefined, 401);
  await call(site, 'account/login', previous, 401);
  await call(site, 'account/recover', { code: ticket.code, password: newSecret() }, 403);
  site.credentials = next;
  await login(site);
  assert.deepEqual(await records(), before);
  console.log(
    'Verified local credential change, revoked sessions and recovery codes, and retained library and run history.',
  );
}
async function setupInBrowser(site) {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(site.base);
  await page.getByLabel('Username', { exact: true }).fill(starter.username);
  await page.getByLabel('Password', { exact: true }).fill(starter.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('Choose your own sign-in').waitFor();
  assert.equal((await page.request.get(site.base + '/api/studio')).status(), 401);
  assert.equal((await page.request.post(site.base + '/api/maintenance/backup', { data: {} })).status(), 401);
  const credentials = (site.credentials = { username: 'dashboard-owner', password: newSecret() });
  await page.getByLabel('New username', { exact: true }).fill(credentials.username);
  await page.getByLabel('New password', { exact: true }).fill(credentials.password);
  await page.getByLabel('Confirm new password').fill('incorrect');
  await page.getByRole('button', { name: 'Save and check this computer' }).click();
  await page.getByText(/passwords don’t match/).waitFor();
  await page.getByLabel('Confirm new password').fill(credentials.password);
  await page.getByRole('button', { name: 'Save and check this computer' }).click();
  await page.getByText('This computer is ready', { exact: true }).waitFor();
  assert.equal((await page.request.get(site.base + '/api/studio')).status(), 200);
  for (const [hash, selector] of [
    ['workspace', '#setupWizard h2'],
    ['connections/components', '.component-grid'],
    ['connections/pairing', '#pairStart'],
    ['connections/maintenance', '#maintenanceBackup'],
  ]) {
    await page.goto(site.base + '/#' + hash);
    await page.locator(selector).waitFor();
    for (const width of [360, 768, 1366]) {
      await page.setViewportSize({ width, height: 820 });
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        hash + ' overflow at ' + width,
      );
    }
    if (process.env.QA_BUDDY_CAPTURE)
      await page.screenshot({ path: 'artifacts/self-' + hash.split('/').at(-1) + '.png', fullPage: true });
  }
  const sourceZip = new ZipWriter(new Uint8ArrayWriter());
  const manifest = await readFile('package.json', 'utf8');
  await sourceZip.add('qa-buddy/package.json', new TextReader(manifest));
  const release = Buffer.from(await sourceZip.close());
  await page.locator('#maintenance summary').filter({ hasText: 'Update status' }).click();
  await page.setInputFiles('#releaseFile', {
    name: 'qa-buddy.zip',
    mimeType: 'application/zip',
    buffer: release,
  });
  await page.fill('#releaseHash', '0'.repeat(64));
  await page.click('#verifyRelease');
  await page.locator('#releaseInfo').filter({ hasText: 'Checksum mismatch' }).waitFor();
  await page.fill('#releaseHash', createHash('sha256').update(release).digest('hex'));
  await page.click('#verifyRelease');
  await page
    .locator('#releaseInfo')
    .filter({ hasText: 'Selected version ' + JSON.parse(manifest).version })
    .waitFor();
  // Round-trip the encrypted download using only the dashboard controls.
  const recoveryPassphrase = newSecret();
  const shot = await sampleEvidence(site);
  await page.check('#includePrivateConfig');
  await page.check('#includeEvidence');
  await page.fill('#backupPassphrase', recoveryPassphrase);
  const pendingDownload = page.waitForEvent('download');
  await page.click('#maintenanceBackup');
  const file = await pendingDownload;
  const backup = await readFile(await file.path());
  assert.equal(JSON.parse(backup).format, 'qa-buddy-recovery-1');
  await page.locator('#maintenance summary').filter({ hasText: 'Restore a backup' }).click();
  await page.setInputFiles('#maintenanceFile', {
    name: file.suggestedFilename(),
    mimeType: 'application/json',
    buffer: backup,
  });
  await page.fill('#restorePassphrase', newSecret());
  await page.click('#checkBackup');
  await page
    .locator('#restorePreview')
    .filter({ hasText: /passphrase/ })
    .waitFor();
  assert(await page.isHidden('#restoreOptions'));
  await page.fill('#restorePassphrase', recoveryPassphrase);
  await page.click('#checkBackup');
  await page.check('#restorePrivateConfig');
  await page.check('#restoreEvidence');
  assert.equal(await page.inputValue('#restoreToken'), '');
  assert(await page.isDisabled('#maintenanceRestore'));
  const confirmation = await page.innerText('#confirmationText');
  assert.match(confirmation, /^RESTORE [a-f0-9]{16} CONFIG EVIDENCE$/);
  await rm(join(site.cwd, 'data', 'evidence', shot));
  await page.fill('#restoreToken', confirmation);
  await page.click('#maintenanceRestore');
  await page
    .locator('#maintenanceStatus')
    .filter({ hasText: /Restored .* records/ })
    .waitFor();
  assert.equal((await page.request.get(site.base + '/api/studio')).status(), 200);
  assert.deepEqual(await (await page.request.get(site.base + '/api/evidence/' + shot)).body(), imageBytes);
  console.log(
    'Verified encrypted backup, wrong-passphrase retry, confirmation and screenshot restore through the dashboard.',
  );
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Username', { exact: true }).waitFor();
  assert.equal((await page.request.get(site.base + '/api/studio')).status(), 401);
  await resetOwner(site, page);
  assert.deepEqual(errors, []);
  console.log('Verified starter account, mandatory replacement, sign out, re-login and three screen widths.');
}
const checks = [
  'see This computer is ready | click Show details | see Results database',
  'click Open guided campaign | see What should QA Buddy test?',
  'click Connections | click Downloads | see Windows runner | see macOS runner',
  'click Connections | click Remote runners | available Generate pairing code',
  'click Connections | click Maintenance | available Download redacted diagnostic',
  'click Migrate QA cases | see QA migration center',
  'click Test library | see Find a test',
];
async function selfCampaign(site, target) {
  const plan = {
    target,
    profiles: ['owner'],
    name: 'QA Buddy · basic operation',
    agent: 'Local',
    source: 'docs',
    mode: 'standard',
  };
  const { script } = await call(site, 'learn', { ...plan, docs: checks.join('\n') });
  assert.equal(script, checks.join('\n'));
  const library = await call(site, 'library', { ...plan, script });
  const { id } = await call(site, 'campaigns', {
    ...plan,
    script,
    library,
    output: 'JSON',
    limit: 1,
    fixture: 'disposable',
    repair: false,
    environment: 'sandbox',
    build: 'self-check',
  });
  await call(site, 'pairing/disconnect', { target }, 409);
  await call(site, 'maintenance/backup', {}, 409);
  let campaign;
  for (let i = 0; i < 500; i++) {
    campaign = await call(site, 'campaigns/' + id);
    if (!['testing', 'reporting'].includes(campaign.status)) break;
    await wait(250);
  }
  const result = campaign.results.at(-1);
  if (campaign.status !== 'passed')
    console.error(
      campaign.status,
      campaign.error,
      result?.failures?.map((f) => [f.title, f.error?.message]),
    );
  assert.equal(campaign.status, 'passed');
  assert.equal(result.passed, checks.length);
  await mkdir('artifacts', { recursive: true });
  await writeFile(
    'artifacts/self-check.json',
    JSON.stringify(
      { testedAt: new Date(), id, run: result.runId, passed: result.passed, failed: result.failed, checks },
      null,
      2,
    ) + '\n',
  );
  console.log('QA Buddy campaign passed', result.passed, 'checks via a paired runner.');
  return id;
}
async function recovery(site, id) {
  const clean = await stack('recovery');
  const auth = (role) =>
    'Basic ' + Buffer.from(role + ':' + clean.env['PACK_MEMBER_' + role.toUpperCase()]).toString('base64');
  clean.env.PACK_TEAM_FILE = join(clean.cwd, 'team.json');
  const members = ['manager', 'tester', 'viewer'].map((role) => {
    const tokenEnv = 'PACK_MEMBER_' + role.toUpperCase();
    clean.env[tokenEnv] = newSecret();
    return { name: role, role, tokenEnv };
  });
  await writeFile(clean.env.PACK_TEAM_FILE, JSON.stringify(members));
  clean.auth = auth('manager');
  const services = launch(clean, 'scripts/dev.mjs');
  await ready(clean.base, services);
  await call(clean, 'account/recover', {}, 403);
  await call(clean, 'account/change', {}, 403);
  for (const role of ['tester', 'viewer']) {
    for (const path of ['maintenance', 'pairing', 'setup/status'])
      await call(clean, path, undefined, 403, auth(role));
    for (const path of ['maintenance/backup', 'maintenance/restore', 'pairing/start', 'components/install'])
      await call(clean, path, {}, 403, auth(role));
  }
  const recoveryPassphrase = newSecret();
  const shot = await sampleEvidence(site);
  const baseline = join(site.cwd, 'data', 'visuals', 'baselines', 'scope', imageHash + '.png');
  await mkdir(join(baseline, '..'), { recursive: true });
  await writeFile(baseline, imageBytes);
  const source = new pg.Client({ connectionString: site.env.DATABASE_URL });
  await source.connect();
  try {
    await source.query('INSERT INTO visual_baselines(scope, case_id, sha256, path) VALUES ($1,$2,$3,$4)', [
      'scope',
      'case',
      imageHash,
      baseline,
    ]);
    await source.query(
      'INSERT INTO artifacts(run_id,name,path,content_type) SELECT id,$1,$2,$3 FROM runs LIMIT 1',
      ['Screenshot', '/api/evidence/' + shot, 'image/png'],
    );
  } finally {
    await source.end();
  }
  const snapshot = await call(site, 'maintenance/backup', {
    includePrivateConfig: true,
    includeEvidence: true,
    recoveryPassphrase,
  });
  assert(!JSON.stringify(snapshot).includes(site.env.PACK_AUTH_STATE_KEY));
  const data = { snapshot, recoveryPassphrase };
  const info = await call(clean, 'maintenance/restore-check', data);
  assert(info.tables.test_library && info.tables.runs && info.tables.campaigns);
  await call(clean, 'maintenance/restore', { ...data, confirmation: 'invalid' }, 400);
  assert.deepEqual(await call(clean, 'library'), []);
  const restored = await call(clean, 'maintenance/restore', {
    ...data,
    confirmation: 'RESTORE ' + info.token + ' CONFIG EVIDENCE',
    restorePrivateConfig: true,
    restoreEvidence: true,
  });
  assert.equal(restored.restored, info.total);
  assert(info.evidenceFiles >= 2);
  const response = await fetch(clean.base + '/api/evidence/' + shot, {
    headers: { authorization: clean.auth },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), imageBytes);
  const visual = launch(
    clean,
    '--input-type=module',
    '-e',
    `
    import { compareVisual } from './apps/api/visual.mjs';
    import { db } from './apps/api/db.mjs';
    const result = await compareVisual({scope: 'scope', caseId: 'case', png: Buffer.from('${imageBytes.toString('hex')}', 'hex')});
    await db.end();
    if (result.state !== 'matched') throw Error('Recovered baseline did not match.');
  `,
  );
  assert.equal(await visual.done, 0);
  console.log('Compared the recovered visual baseline and downloaded the restored screenshot.');
  assert.deepEqual(await call(clean, 'library'), await call(site, 'library'));
  assert.deepEqual(await call(clean, 'campaigns/' + id), await call(site, 'campaigns/' + id));
  assert.deepEqual(await call(clean, 'runs'), await call(site, 'runs'));
  assert.equal(
    await readFile(join(restored.recoveredConfig, '.env'), 'utf8'),
    await readFile(join(site.cwd, '.env'), 'utf8'),
  );
  assert((await readFile(join(clean.cwd, '.env'), 'utf8')).includes(clean.env.PACK_AUTH_STATE_KEY));
  console.log(
    'Confirmed manager restrictions and recovered',
    info.total,
    'records with separate private settings on a clean install.',
  );
}
async function checkWindowsInspection(controller, page) {
  // Unix can execute the synthetic pipe peer directly. Native UIA runs separately in the Windows lane.
  if (process.platform === 'win32') return;
  const id = 'windows-self',
    target = 'app:' + id;
  const path = join(root, 'windows-mode'),
    agent = join(root, 'desktop-double.cjs');
  const file = join(root, 'windows.json'),
    runnerPort = await port();
  await copyFile('tests/windows/agent-double.cjs', agent);
  await chmod(agent, 0o700);
  await writeFile(file, JSON.stringify([{ id, path, agent, kind: 'windows', backend: 'uia3' }]));
  const { code } = await call(controller, 'pairing/start', {
    id,
    kind: 'windows',
    endpoint: origin(runnerPort),
  });
  const runner = launch(
    {
      cwd: root,
      env: {
        ...runtime,
        PACK_RUNNER_PORT: runnerPort,
        PACK_RUNNER_TOKEN: newSecret(),
        PACK_RUNNER_PAIR_CODE: code,
        PACK_APPS_FILE: file,
      },
    },
    resolve('apps/runner/server.mjs'),
  );
  await once(runner.stdout, 'data');
  await call(controller, 'pairing/finish', { code });
  await page.goto(controller.base + '/#intelligence');
  await page.reload();
  await page.selectOption('#intelTarget', target);
  await page.check('#sandboxSession');
  const inspect = async (mode) => {
    await writeFile(path, mode);
    await page.getByRole('button', { name: 'Inspect opening window' }).click();
  };
  await inspect('slow');
  await page.getByRole('button', { name: 'Stop discovery' }).click();
  await page
    .locator('#intelStatus')
    .filter({ hasText: /stopped.*closed/ })
    .waitFor();
  await inspect('corrupt');
  await page
    .locator('#intelStatus')
    .filter({ hasText: /invalid JSON.*inspect/ })
    .waitFor();
  assert(!(await page.innerText('#intelStatus')).includes('PRIVATE'));
  await inspect('ambiguous');
  await page.getByRole('button', { name: 'Window 1 · active' }).click();
  const review = page.getByRole('dialog', { name: 'Review Windows inventory' });
  await review.waitFor();
  assert(!(await review.innerText()).includes('PRIVATE'));
  await review.getByText('Discard', { exact: true }).click();
  await page.locator('#intelStatus').filter({ hasText: 'discarded' }).waitFor();
  assert.equal((await call(controller, 'intelligence', { target })).scan, undefined);
  await inspect('noisy');
  await review.getByText('Share reviewed map').click();
  await page.locator('#intelStatus').filter({ hasText: 'inventory shared' }).waitFor();
  assert.equal((await call(controller, 'intelligence', { target })).scan.sessions, 1);
  await page.getByText('Windows inventories', { exact: true }).click();
  await page.getByRole('button', { name: 'Revoke inventory' }).click();
  await page.getByText('Windows inventories', { exact: true }).waitFor({ state: 'detached' });
  await page.click('#mapDesktop');
  await page.check('#learnPath');
  await page.click('[data-desktop-action="launch"]');
  await page.click('[data-record-step="click @id:Open"]');
  await page.click('[data-record-step="click @id:Cancel"]');
  await page.waitForSelector('[data-record-step="click @id:Open"]');
  await page.click('[data-desktop-action="stop-record"]');
  await review.waitFor();
  assert.equal((await call(controller, 'intelligence', { target })).scan, undefined);
  await review.getByText('Share reviewed map').click();
  await page.waitForSelector('#learnReceipt');
  const recorded = (await call(controller, 'intelligence', { target })).scan;
  assert.deepEqual(recorded.edges.map((e) => e.label), ['@id:Open', '@id:Cancel']);
  assert(!JSON.stringify(recorded).includes('PRIVATE'));
  await page.goto(controller.base + '/#intelligence');
  await page.selectOption('#intelTarget', target);
  await page.check('#sandboxSession');
  await page.click('#mapDesktop');
  await writeFile(path, 'focus');
  await page.check('#learnPath');
  await page.click('[data-desktop-action="launch"]');
  await page.click('#windowsLookup summary');
  await page.fill('#windowsSelector', '@id:Open');
  await page.click('[data-desktop-action="lookup"]');
  await page.locator('#windowsDetail').filter({ hasText: 'Invoke' }).waitFor();
  assert.equal(await page.inputValue('#desktopSteps'), '');
  await page.click('[data-record-step="click @id:Open"]');
  await page.locator('#recordState').filter({ hasText: 'Paused' }).waitFor();
  assert(await page.isDisabled('#desktopAction'));
  assert(await page.isDisabled('[data-desktop-action="record"]'));
  assert.equal(await page.locator('[data-record-step]').count(), 0);
  await page.click('[data-desktop-action="snapshot"]');
  await page.waitForSelector('[data-record-step="click @id:Cancel"]');
  assert(await page.isEnabled('#desktopAction'));
  assert.equal(await page.inputValue('#desktopSteps'), 'click @id:Open');
  await page.click('[data-desktop-action="windows"]');
  await page.locator('#windowsChoices').filter({ hasText: 'Window 2' }).waitFor();
  assert.equal(await page.locator('#windowsChoices button').count(), 2);
  assert(await page.isDisabled('#desktopAction'));
  await page.click('[data-desktop-action="selectWindow"][data-choice="2"]');
  await page.waitForSelector('[data-record-step="click @id:Cancel"]');
  assert(await page.isEnabled('#desktopAction'));
  assert.equal(await page.inputValue('#desktopSteps'), 'click @id:Open');
  await page.click('[data-desktop-action="stop-record"]');
  await page.waitForURL('**/#builder');
  assert.deepEqual((await call(controller, 'intelligence', { target })).scan, recorded);
  await call(controller, 'pairing/disconnect', { target });
  await stop(runner);
  console.log('Verified paired Windows discovery controls and inventory review with a synthetic pipe peer.');
}

let browser;
try {
  const site = await stack('dashboard');
  const service = launch(site, 'scripts/launch-local.mjs', '--guided');
  await ready(site.base, service);
  await setupInBrowser(site);
  const status = await call(site, 'setup/prepare', {});
  assert(status.ready, JSON.stringify(status.checks.filter((c) => !c.ok)));
  await downloads(site);
  const controller = await stack('controller');
  let server = launch(controller, 'scripts/dev.mjs');
  await ready(controller.base, server);
  await login(controller, true);
  const id = 'buddy-self',
    target = 'app:' + id,
    runnerPort = await port();
  const endpoint = origin(runnerPort);
  const operators = await browser.newPage();
  operators.setDefaultTimeout(15000);
  await operators.request.post(controller.base + '/api/account/login', { data: controller.credentials });
  await operators.goto(controller.base + '/#connections/pairing');
  await operators.fill('#pairStart [name=label]', 'QA Buddy dashboard');
  await operators.fill('#pairStart [name=id]', id);
  await operators.selectOption('#pairStart [name=kind]', 'web');
  await operators.fill('#pairStart [name=endpoint]', endpoint);
  await operators.click('#pairStart button');
  const code = await operators.innerText('#pairCode pre');
  assert.match(code, /^[A-F0-9]{32}$/);
  await operators.click('#finishPair');
  await operators
    .locator('#pairError')
    .filter({ hasText: /unavailable/ })
    .waitFor();
  const catalog = join(root, 'runner.json');
  await writeFile(
    catalog,
    JSON.stringify([
      {
        id,
        kind: 'web',
        path: site.base + '/',
        profiles: [
          {
            id: 'owner',
            label: 'Workspace owner',
            method: 'password',
            usernameLabel: 'Username',
            passwordLabel: 'Password',
            submitLabel: 'Sign in',
            verifyText: 'Sign out',
            usernameEnv: 'PACK_AUTH_SELF_USER',
            passwordEnv: 'PACK_AUTH_SELF_PASSWORD',
          },
        ],
      },
    ]),
  );
  const token = newSecret();
  const runner = launch(
    {
      cwd: root,
      env: {
        ...runtime,
        PACK_RUNNER_PORT: runnerPort,
        PACK_AUTH_SELF_USER: site.credentials.username,
        PACK_AUTH_SELF_PASSWORD: site.credentials.password,
        PACK_RUNNER_TOKEN: token,
        PACK_RUNNER_PAIR_CODE: code,
        PACK_APPS_FILE: catalog,
      },
    },
    resolve('apps/runner/server.mjs'),
  );
  await once(runner.stdout, 'data');
  await operators.click('#finishPair');
  await operators.click('#pairedRunners [data-verify]');
  await operators.locator('#pairCode').filter({ hasText: 'connected and ready' }).waitFor();
  await checkWindowsInspection(controller, operators);
  await operators.close();
  assert.equal((await call(controller, 'pairing')).runners[0].target, target);
  await call(controller, 'pairing/finish', { code }, 410);
  await stop(server);
  server = launch(controller, 'scripts/dev.mjs');
  await ready(controller.base, server);
  await call(controller, 'studio', undefined, 401);
  await login(controller);
  assert((await call(controller, 'pairing/verify', { target })).configured);
  for (const path of ['studio', 'pairing', 'maintenance/diagnostic']) {
    const value = JSON.stringify(await call(controller, path));
    for (const privateValue of [code, token, controller.env.PACK_AUTH_STATE_KEY])
      assert(!value.includes(privateValue));
  }
  console.log('Verified paired runner after controller restart and rejected code reuse.');
  const campaignId = await selfCampaign(controller, target);
  await changeOwner(controller, campaignId);
  assert((await call(controller, 'pairing/verify', { target })).configured);
  await recovery(controller, campaignId);
  await stop(runner);
  assert.match((await call(controller, 'pairing/verify', { target }, 503)).error, /unavailable|tunnel/i);
  await call(controller, 'pairing/disconnect', { target });
  assert.deepEqual((await call(controller, 'pairing')).runners, []);
  if (process.argv.includes('--regression')) {
    for (const file of ['studio', 'beta', 'migration']) {
      const check = launch(
        {
          cwd: process.cwd(),
          env: {
            ...runtime,
            PACK_DASHBOARD_URL: site.base,
            QA_BUDDY_TEST_USER: site.credentials.username,
            QA_BUDDY_TEST_PASSWORD: site.credentials.password,
            QA_BUDDY_DISPOSABLE: '1',
          },
        },
        'scripts/' + file + '-check.mjs',
      );
      assert.equal(await check.done, 0, file + ' regression failed');
      console.log(file + ' regression passed');
    }
  }
  const shutdown = launch(site, 'scripts/launch-local.mjs', '--stop');
  assert.equal(await shutdown.done, 0);
  await Promise.race([
    service.done.then((code) => assert.equal(code, 0)),
    wait(8000, null, { ref: false }).then(() =>
      assert.fail('Stop launcher did not shut down the supervised app.'),
    ),
  ]);
  assert(!existsSync(join(site.cwd, '.qa-buddy-launcher.json')));
  console.log('Verified offline detection, disconnect and launcher stop.');
} finally {
  await browser?.close();
  await Promise.all([...children].map(stop));
  for (const schema of schemas) await db.query('DROP SCHEMA ' + schema + ' CASCADE');
  await db.end();
  await rm(root, { recursive: true, force: true });
}
