// Exercise a real HTTPS server with temporary PostgreSQL schemas and synthetic credentials.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { get } from 'node:https';
import { parseEnv } from 'node:util';
import { certificateFlag } from '../apps/runner/dashboard-client.mjs';
import { chooseServer, inspectTestCertificate } from '../apps/runner/team-client.mjs';
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';
import { installFile, writeInstallState, lockfileHash } from './local-launcher.mjs';
import { localAccount, initial } from '../apps/api/local-account.mjs';

const conn = new URL(
  process.env.PACK_TEST_DATABASE_URL ||
    'postgresql://pack:' + encodeURIComponent(process.env.PACK_DB_PASSWORD) + '@127.0.0.1:55475/pack',
);
assert(['localhost', '127.0.0.1', '[::1]'].includes(conn.hostname));
const db = new pg.Client({ connectionString: conn.href });
await db.connect();
const secret = () => randomBytes(24).toString('hex');
const schema = 'central_' + randomUUID().replaceAll('-', '');
const cwd = await mkdtemp(join(tmpdir(), 'qa-central-'));
const owner = { username: 'owner', password: secret() };
const temp = secret(),
  password = secret();
const sample = { name: 'Cart smoke', script: 'see Pack Coffee Co.', mode: 'standard' };
async function port() {
  const service = createServer().listen(0, '127.0.0.1');
  await once(service, 'listening');
  const n = service.address().port;
  await new Promise((done) => service.close(done));
  return String(n);
}
const origin = 'https://127.0.0.1:' + (await port());
const runtime = Object.fromEntries(
  [
    'PATH',
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'TEMP',
    'TMPDIR',
    'TMP',
    'PLAYWRIGHT_BROWSERS_PATH',
    'CFFIXED_USER_HOME',
  ]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);
const env = {
  ...runtime,
  PACK_CENTRAL_ORIGIN: origin,
  PACK_AUTH_STATE_KEY: randomBytes(32).toString('hex'),
  APP_PORT: await port(),
  DASHBOARD_PORT: await port(),
  QA_BUDDY_MODE: 'central',
  QA_BUDDY_NO_OPEN: '1',
};
const target = 'http://127.0.0.1:' + env.APP_PORT + '/';
let browser, child, done, runner;
const failures = [];
async function start(launcher = false) {
  child = spawn(process.execPath, launcher ? ['scripts/launch-local.mjs'] : ['scripts/dev.mjs'], {
    cwd,
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  done = once(child, 'exit');
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw Error('Central server stopped early.');
    const r = await context.request.get(origin + '/api/health', { timeout: 1000 }).catch(() => null);
    if (r?.ok()) {
      await context.close();
      return;
    }
    await wait(100);
  }
  throw Error('Central server failed to start.');
}
async function stop() {
  if (child?.exitCode === null) {
    child.kill('SIGTERM');
    await done;
  }
}
async function client() {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (err) => failures.push(err.message));
  const api = async (path, data, expected = 200) => {
    const r = await context.request.fetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { Origin: origin },
      data,
    });
    assert.equal(
      r.status(),
      expected,
      path + ' returned ' + r.status() + (r.ok() ? '' : ' ' + (await r.text()).slice(0, 150)),
    );
    if (r.headers()['content-type']?.includes('json')) return r.json();
    return r.body();
  };
  return { api, page, context };
}
async function signIn(page, credentials) {
  await page.goto(origin);
  await page.getByLabel('Username', { exact: true }).fill(credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}
try {
  await db.query('CREATE SCHEMA ' + schema);
  await db.query('SET search_path=' + schema);
  conn.searchParams.set('options', '-c search_path=' + schema);
  env.DATABASE_URL = conn.href;
  await symlink(resolve('apps'), join(cwd, 'apps'), 'junction');
  await symlink(resolve('scripts'), join(cwd, 'scripts'), 'junction');
  await copyFile('package.json', join(cwd, 'package.json'));
  await copyFile('package-lock.json', join(cwd, 'package-lock.json'));
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), 'junction');
  await writeFile(join(cwd, '.env'), `PACK_AUTH_STATE_KEY=${env.PACK_AUTH_STATE_KEY}\n`, { mode: 0o600 });
  writeInstallState(join(cwd, installFile), lockfileHash());
  await mkdir(join(cwd, 'data', 'evidence'), { recursive: true });
  const shot = randomUUID() + '.png';
  await writeFile(join(cwd, 'data', 'evidence', shot), 'synthetic');
  const local = await localAccount(db, 0);
  const req = { method: 'POST', headers: {} },
    res = {
      setHeader: (_, value) => {
        req.headers.cookie = value.split(';')[0];
      },
    };
  await local.handle(req, res, '/api/account/login', initial);
  await local.handle(req, res, '/api/account/activate', owner);
  // A previous standalone library is adopted without copying any rows.
  await db.query(
    'CREATE TABLE test_library (id bigserial PRIMARY KEY,target text NOT NULL,name text NOT NULL,revisions jsonb NOT NULL, UNIQUE(target,name))',
  );
  await db.query('INSERT INTO test_library(target,name,revisions) VALUES($1,$2,$3)', [
    target,
    'Legacy case',
    JSON.stringify([{ ...sample, target }]),
  ]);
  // Drive the same interactive certificate and listener setup used on a fresh installation.
  const wizard = spawn(process.execPath, ['scripts/setup-central.mjs'], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 15000,
  });
  let output = '';
  const answers = [
    ['Team HTTPS address', origin],
    ['Server addresses by number', '127.0.0.1'],
    ['Generate a 30-day', 'y'],
    ['Enable central mode', 'y'],
  ];
  wizard.stdout.on('data', (buffer) => {
    output += buffer;
    if (answers.length && output.includes(answers[0][0])) {
      wizard.stdin.write(answers.shift()[1] + '\n');
      output = '';
    }
  });
  assert.equal((await once(wizard, 'exit'))[0], 0);
  assert.equal(answers.length, 0);
  Object.assign(env, parseEnv(await readFile(join(cwd, '.env'), 'utf8')));
  assert.equal(env.PACK_CENTRAL_ORIGIN, origin);
  assert.equal(env.QA_BUDDY_MODE, 'central');
  assert.ok(env.PACK_CENTRAL_CERT && env.PACK_CENTRAL_KEY);
  execFileSync(process.execPath, ['scripts/setup-central.mjs', '--check'], { cwd, env, stdio: 'inherit' });
  browser = await chromium.launch();
  await start();
  const cert = await inspectTestCertificate(origin);
  const prompts = (...answers) => ({ question: async () => answers.shift() });
  await assert.rejects(chooseServer(prompts(origin, 'y', 'n')), /not accepted/);
  assert.equal(
    (await chooseServer(prompts(origin, 'y', 'yes'), true)).certificate.fingerprint,
    cert.fingerprint,
  );
  const strict = await browser.newPage();
  await assert.rejects(strict.goto(origin), /CERT_AUTHORITY_INVALID/);
  await strict.close();
  const isolated = await chromium.launch({ args: [certificateFlag(cert)] });
  try {
    const trusted = await isolated.newPage();
    assert.equal((await trusted.goto(origin + '/api/health')).status(), 200);
  } finally {
    await isolated.close();
  }
  const admin = await client(),
    worker = await client();
  const a = admin.api,
    t = worker.api;
  await t('p/default/library', undefined, 401);
  await t('admin/network', undefined, 401);
  assert.equal(
    (
      await worker.context.request.post(origin + '/api/account/login', {
        headers: { origin: 'https://other.test' },
        data: owner,
      })
    ).status(),
    403,
  );
  await a('account/login', initial, 401);
  await signIn(admin.page, owner);
  await admin.page.locator('#projectPicker').waitFor();
  await admin.page.getByRole('button', { name: 'Administration', exact: true }).click();
  const modal = admin.page.locator('#teamConsole');
  await modal.getByLabel('Project name', { exact: true }).fill('Operations');
  await modal.getByRole('button', { name: 'Create project' }).click();
  await modal.getByText(/Project created/).waitFor();
  if (process.env.QA_BUDDY_CAPTURE) await admin.page.screenshot({ path: 'artifacts/central-admin.png' });
  const other = (await a('account')).projects.find((p) => p.name === 'Operations').id;
  const root = 'p/default/',
    scope = 'p/' + other + '/';
  assert.equal((await a(root + 'library'))[0].name, 'Legacy case');
  const legacy = await a(root + 'library', { ...sample, target });
  const fresh = await a(scope + 'library');
  assert.deepEqual(fresh, []);
  await a(scope + 'maintenance');
  assert.equal((await a(root + 'evidence/' + shot)).toString(), 'synthetic');
  await a(scope + 'evidence/' + shot, undefined, 404);
  assert.equal((await a(root + 'studio')).parallel, true);
  await a('admin/parallel', { enabled: 'false' }, 400);
  await modal.getByRole('button', { name: 'Runners', exact: true }).click();
  const parallel = modal.getByLabel('Enable parallel execution for all projects');
  assert(await parallel.isChecked());
  await parallel.uncheck();
  await modal.getByRole('button', { name: 'Save for next restart' }).click();
  await modal.getByText(/A change is pending restart/).waitFor();
  assert.deepEqual(await a('admin/parallel'), { active: true, selected: false, pinned: false });
  assert.equal((await a(scope + 'studio')).parallel, true);
  await modal.getByRole('button', { name: 'AI & knowledge sources' }).click();
  await modal.getByLabel('Reference title').fill('Dispatch manual');
  await modal.getByLabel('Reference text').fill('Select Scheduling from the dispatch menu.');
  await modal.getByRole('button', { name: 'Save research settings' }).click();
  await modal.getByText('Research settings saved.').waitFor();
  const query = { action: 'get', target };
  assert.equal((await a(root + 'research', query)).documents.length, 1);
  assert.equal((await a(scope + 'research', query)).documents.length, 0);
  const network = await a('admin/network');
  assert.deepEqual(network.active, ['127.0.0.1']);
  assert.equal(network.fingerprint, cert.fingerprint);
  await a('admin/network', { addresses: [] }, 400);
  await a('admin/network', { addresses: ['0.0.0.0'] }, 400);
  await modal.getByRole('button', { name: 'Network', exact: true }).click();
  await modal.getByText('Team HTTPS address', { exact: true }).waitFor();
  const ipv6 = network.available.some(({ address }) => address === '::1');
  if (ipv6) await modal.locator('input[value="::1"]').check();
  await modal.getByRole('button', { name: 'Save for next restart' }).click();
  await modal.getByText(/Saved. Restart QA Buddy/).waitFor();
  const staged = await a('admin/network');
  assert.deepEqual(staged.active, network.active);
  assert.deepEqual(staged.selected.sort(), ipv6 ? ['127.0.0.1', '::1'] : ['127.0.0.1']);
  await modal.getByRole('button', { name: 'Users', exact: true }).click();
  await modal.getByLabel('Username', { exact: true }).fill('casey');
  await modal.getByLabel('Temporary password', { exact: true }).fill(temp);
  await modal.getByRole('button', { name: 'Add user' }).click();
  await modal.getByText('casey', { exact: true }).first().waitFor();
  const manage = (action, data) => a('admin', { action, ...data });
  await manage('group', { name: 'QA' });
  await manage('member', { name: 'QA', username: 'casey', add: true });
  const grant = (role) => manage('grant', { subject: 'group:QA', project: other, role });
  await grant('viewer');
  await signIn(worker.page, { username: 'casey', password: temp });
  await worker.page.getByLabel('New password', { exact: true }).waitFor();
  await t(scope + 'studio', undefined, 403);
  await worker.page.getByLabel('New password', { exact: true }).fill(password);
  await worker.page.getByLabel('Confirm new password').fill(password);
  await worker.page.getByRole('button', { name: 'Save password' }).click();
  await worker.page.locator('#projectPicker').waitFor();
  assert.equal(await worker.page.locator('#projectPicker').inputValue(), other);
  await t('admin', undefined, 403);
  await t('admin/parallel', undefined, 403);
  await t('admin/parallel', { enabled: true }, 403);
  await t('admin/network', undefined, 403);
  await t('admin/network', { addresses: ['127.0.0.1'] }, 403);
  await t('admin', { action: 'project', name: 'Fail' }, 403);
  for (const endpoint of [
    'library',
    'runs',
    'studio',
    'evidence/' + shot,
    'reports',
    'team/overview',
    'pairing',
  ])
    await t(root + endpoint, undefined, 403);
  await t(scope + 'library', { ...sample, target }, 403);
  await t(scope + 'pairing/start', {}, 403);
  await t(scope + 'team/queue', legacy, 403);
  console.log('HTTPS, owner upgrade, user creation, forced password change and project isolation passed.');
  const tunnel = process.env.QA_BUDDY_TEST_TUNNEL === '1';
  const runnerPort = await port(),
    runnerToken = randomBytes(32).toString('hex'),
    remote = 'app:central-demo';
  const catalog = join(cwd, 'runner.json');
  await writeFile(catalog, JSON.stringify([{ id: 'central-demo', kind: 'web', path: target }]));
  await modal.getByRole('button', { name: 'Runners', exact: true }).click();
  await modal.getByRole('link', { name: 'Pair, verify or disconnect a runner' }).click();
  const pairing = admin.page.locator('#pairStart');
  await pairing.locator('[name=label]').fill('Team browser');
  await pairing.locator('[name=id]').fill('central-demo');
  await pairing.locator('[name=kind]').selectOption('web');
  await pairing.locator('[name=connection]').selectOption(tunnel ? 'manual' : 'outbound');
  if (tunnel) await pairing.locator('[name=endpoint]').fill('http://127.0.0.1:' + runnerPort);
  else {
    assert(await pairing.locator('[name=endpoint]').isHidden());
    assert.equal(await pairing.locator('#outboundInfo strong').innerText(), origin);
  }
  await pairing.getByRole('button', { name: 'Generate pairing code' }).click();
  const ticket = { code: await admin.page.locator('#pairCode pre').innerText() };
  const runnerEnv = {
    ...runtime,
    PACK_RUNNER_PORT: runnerPort,
    PACK_APPS_FILE: catalog,
    PACK_RUNNER_TOKEN: runnerToken,
    PACK_RUNNER_PAIR_CODE: ticket.code,
  };
  if (!tunnel) {
    runnerEnv.PACK_RUNNER_SERVER = origin;
    await a(root + 'pairing/finish', { code: ticket.code }, 425);
    const rejected = (extra) =>
      spawn(process.execPath, ['apps/runner/server.mjs'], {
        cwd,
        env: { ...runnerEnv, ...extra },
        stdio: 'ignore',
      });
    for (const extra of [{}, { PACK_RUNNER_TEST_FINGERPRINT: 'incorrect' }])
      assert.equal((await once(rejected(extra), 'exit'))[0], 1);
    runnerEnv.PACK_RUNNER_TEST_FINGERPRINT = cert.fingerprint;
  }
  runner = spawn(process.execPath, ['apps/runner/server.mjs'], {
    cwd,
    env: runnerEnv,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(runner.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  await admin.page.locator('#finishPair').click();
  await admin.page.locator('#pairedRunners').getByText('Team browser', { exact: true }).waitFor();
  await a(root + 'pairing/finish', { code: ticket.code }, 410);
  assert(!JSON.stringify(await a(root + 'pairing')).includes(runnerToken));
  if (!tunnel) {
    const unused = createServer().listen(runnerPort, '127.0.0.1');
    await once(unused, 'listening');
    unused.close();
    console.log(
      'Verified test certificate opt-in on both clients, code reuse rejection and outbound-only runner.',
    );
  }
  assert(!(await t(scope + 'studio')).targets.includes(remote));
  await t(scope + 'team/assign', { target: remote, destination: 'default' }, 403);
  const assigned = await a(root + 'team/assign', { target: remote, destination: other });
  assert.deepEqual(assigned, { assigned: true });
  assert((await a(scope + 'pairing/verify', { target: remote })).configured);
  assert(!JSON.stringify(await t(scope + 'studio')).includes(runnerToken));
  await a(root + 'pairing/disconnect', { target: remote });
  assert(!(await a(root + 'studio')).targets.includes(remote));
  const direct = (role) => manage('grant', { subject: 'user:casey', project: other, role });
  await direct('manager');
  assert.equal((await t('account')).projects[0].role, 'manager');
  await t(scope + 'maintenance', undefined, 403);
  await t(scope + 'team/assign', { target: remote, destination: 'default' }, 403);
  await direct('remove');
  assert.equal((await t('account')).projects[0].role, 'viewer');
  await grant('tester');
  await t(scope + 'research', { action: 'configure', target }, 403);
  await t(scope + 'research', { action: 'approve', target }, 403);
  assert.equal((await t(scope + 'research', { action: 'get', target })).admin, false);
  const share = await a(root + 'team/share', { ...legacy, destination: other });
  await t(scope + 'team/import', { id: share.id, target: remote, name: 'Imported case' });
  const [plan] = await t(scope + 'library');
  assert.equal(plan.name, 'Imported case');
  assert.equal((await a(root + 'library'))[0].name, sample.name);
  await a(root + 'team/withdraw', { id: share.id });
  await t(scope + 'team/import', { id: share.id, target }, 404);
  await worker.page.reload();
  await worker.page.getByRole('button', { name: 'Run queue' }).click();
  await worker.page.setViewportSize({ width: 375, height: 820 });
  await worker.page.locator('#teamConsole').getByRole('button', { name: 'Queue test' }).waitFor();
  assert(
    await worker.page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector('#teamConsole').scrollWidth <=
          document.querySelector('#teamConsole').clientWidth + 1,
    ),
  );
  if (process.env.QA_BUDDY_CAPTURE) await worker.page.screenshot({ path: 'artifacts/central-mobile.png' });
  await worker.page.locator('#teamConsole').getByRole('button', { name: 'Queue test' }).click();
  await worker.page.getByText(/Test queued/).waitFor();
  const queue = async () => (await t(scope + 'team/overview')).jobs;
  for (let i = 0; i < 60 && !(await queue())[0]?.campaign; i++) await wait(150);
  const job = (await queue())[0];
  assert.equal(job.status, 'launched', job.note);
  let run;
  for (let i = 0; i < 90; i++) {
    run = await t(scope + 'campaigns/' + job.campaign);
    if (!['testing', 'reporting'].includes(run.status)) break;
    await wait(200);
  }
  assert.equal(run.status, 'passed', run.error);
  assert((await t(scope + 'runs')).length);
  assert.equal((await a(root + 'runs')).length, 0);
  await a(root + 'campaigns/' + job.campaign, undefined, 404);
  const future = await t(scope + 'team/queue', {
    id: plan.id,
    revision: plan.revision,
    due: new Date(Date.now() + 60000),
  });
  await t(scope + 'team/cancel', future);
  const pending = await t(scope + 'team/queue', {
    id: plan.id,
    revision: plan.revision,
    due: new Date(Date.now() + 1600),
  });
  await grant('viewer');
  for (let i = 0; i < 50 && !(await queue()).some((j) => j.id === pending.id && j.status === 'failed'); i++)
    await wait(120);
  assert((await queue()).some((j) => j.id === pending.id && j.status === 'failed'));
  const audit = (await a('admin')).audit;
  assert(audit.some((e) => e.actor === 'casey' && e.project === other && e.action === 'queue.launched'));
  assert(!JSON.stringify(audit).includes(temp));
  const oldSession = await client();
  await oldSession.api('account/login', { username: 'casey', password });
  const replacement = secret();
  await t('account/password', { password: replacement, currentPassword: password });
  await oldSession.api(scope + 'studio', undefined, 401);
  await t('account/login', { username: 'casey', password }, 401);
  await t('account/login', { username: 'casey', password: replacement });
  await manage('enable', { username: 'casey', enabled: false });
  await t(scope + 'library', undefined, 401);
  await t('account/login', { username: 'casey', password: replacement }, 401);
  console.log(
    'Shared revision copy, real queued campaign, cancellation, permission recheck, audit and disabled account passed.',
  );
  await stop();
  env.PACK_PARALLEL_RUNNERS = '1';
  env.PACK_VISION_MODEL = 'fixture';
  env.PACK_VISION_KEY_SECOND = 'fixture-secret-for-routing';
  env.PACK_VISION_ROUTES = JSON.stringify([
    { model: 'second', url: 'https://example.test/v1/responses', keyEnv: 'PACK_VISION_KEY_SECOND' },
  ]);
  env.PACK_VISION_SHARED = '1';
  await start();
  await a('account/login', owner);
  assert.deepEqual(await a('admin/parallel'), { active: true, selected: true, pinned: true });
  await a('admin/parallel', { enabled: false }, 409);
  assert.equal((await a(scope + 'studio')).parallel, true);
  assert.equal((await a(scope + 'studio')).vision, 'http://127.0.0.1:11434');
  const shared = await a(scope + 'studio');
  assert.match(shared.visionRoutes, /second @ https:\/\/example.test/);
  assert(!JSON.stringify(shared).includes(env.PACK_VISION_KEY_SECOND));
  await stop();
  delete env.PACK_PARALLEL_RUNNERS;
  delete env.PACK_VISION_SHARED;
  await start(true);
  await a('account/login', owner);
  assert.equal((await a(root + 'studio')).parallel, false);
  assert.equal((await a(scope + 'studio')).parallel, false);
  assert.equal((await a(scope + 'studio')).vision, null);
  assert.equal((await a(scope + 'studio')).visionRoutes, null);
  assert.deepEqual((await a('admin/network')).active.sort(), staged.selected);
  if (ipv6) {
    const probe = (host) =>
      new Promise((resolve, reject) => {
        const req = get(
          {
            hostname: '::1',
            port: new URL(origin).port,
            path: '/api/health',
            ca: cert.ca,
            headers: { Host: host },
            checkServerIdentity: (_, peer) =>
              peer.fingerprint256 === cert.fingerprint ? undefined : Error('Certificate mismatch'),
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
      });
    assert.equal(await probe(new URL(origin).host), 200);
    assert.equal(await probe('other.test'), 403);
    console.log(
      'Verified simultaneous IPv4 and IPv6 HTTPS listeners, one origin and administrator-only changes.',
    );
  }
  assert.equal((await a(scope + 'library'))[0].name, 'Imported case');
  assert.equal((await a(root + 'library'))[0].name, sample.name);
  assert.equal((await a(scope + 'campaigns/' + job.campaign)).status, 'passed');
  assert((await a(scope + 'pairing/verify', { target: remote })).configured);
  await a(scope + 'pairing/disconnect', { target: remote });
  console.log('Runner assignment, queued remote execution, restart and independent disconnect passed.');
  await manage('archive', { project: other, archived: true });
  await a(scope + 'studio', undefined, 403);
  assert.deepEqual(failures, []);
  const shutdown = spawn(process.execPath, ['scripts/launch-local.mjs', '--stop'], {
    cwd,
    env,
    stdio: 'ignore',
  });
  assert.equal((await once(shutdown, 'exit'))[0], 0);
  assert.equal((await done)[0], 0);
  console.log('Launcher restart and stop, project data persistence and archive controls passed.');
} finally {
  if (runner?.exitCode === null) runner.kill();
  await browser?.close();
  await stop();
  const spaces = await db
    .query('SELECT space FROM ' + schema + '.hub_projects WHERE space IS NOT NULL')
    .catch(() => ({ rows: [] }));
  for (const { space } of spaces.rows)
    if (/^qb_[a-f0-9]{32}$/.test(space)) await db.query('DROP SCHEMA IF EXISTS ' + space + ' CASCADE');
  await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await db.end();
  await rm(cwd, { recursive: true, force: true });
}
