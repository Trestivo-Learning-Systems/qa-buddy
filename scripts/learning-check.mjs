// Launch only against an isolated database. No live native app, model or external service is contacted.
import pg from 'pg';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

assert.ok(
  process.env.QA_BUDDY_DISPOSABLE === '1' && process.env.PACK_TEST_DATABASE_URL,
  'Set QA_BUDDY_DISPOSABLE=1 and PACK_TEST_DATABASE_URL to an isolated test database.',
);
const root = await mkdtemp(join(tmpdir(), 'buddy-learning-'));
const children = [],
  servers = [],
  errors = [];
const secret = randomUUID();
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  DATABASE_URL: process.env.PACK_TEST_DATABASE_URL,
  PACK_APPS_FILE: join(root, 'apps.json'),
  PACK_RUNNER_SAMPLE: secret,
  PACK_PARALLEL_RUNNERS: '1',
  PACK_VISION_MODEL: 'mock',
  PACK_TEAM_FILE: join(root, 'members.json'),
  PACK_MEMBER_TEST: secret,
  PACK_MEMBER_VIEW: randomUUID(),
  PACK_OUTCOMES_FILE: join(root, 'outcomes.json'),
  PACK_OUTCOME_TEST: process.env.PACK_TEST_DATABASE_URL,
};
async function listen(handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  return server.address().port;
}
async function launch(name) {
  const port = await listen();
  await new Promise((resolve) => servers.pop().close(resolve));
  env[name.toUpperCase() + '_PORT'] = String(port);
  const proc = spawn(process.execPath, ['apps/' + name + '/server.mjs'], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(proc);
  await Promise.race([
    once(proc.stdout, 'data'),
    once(proc, 'exit').then(() => {
      throw Error('Server exited');
    }),
  ]);
  return 'http://127.0.0.1:' + port;
}
async function read(req) {
  let text = '';
  for await (const c of req) text += c;
  return JSON.parse(text);
}
function snapshot(ready) {
  return {
    backend: 'uia2',
    windowToken: ready ? '2' : '1',
    windowIdentity: (ready ? 'b' : 'a').repeat(64),
    candidates: 1,
    elapsedMs: 500,
    text: ready ? 'Ready' : 'Orders',
    controls: (ready ? ['Back'] : ['Pickup', 'Delivery']).map((name) => ({
      name,
      automationId: name + 'Tab',
      controlType: 'TabItem',
      enabled: true,
      selector: name,
      role: 'button',
    })),
  };
}
const admin = new pg.Client({ connectionString: env.DATABASE_URL });
await admin.connect();
const schema = 'learning_' + randomUUID().replaceAll('-', '');
await admin.query('CREATE SCHEMA ' + schema);
let browser;
try {
  const database = new URL(env.DATABASE_URL);
  database.searchParams.set('options', '-c search_path=' + schema);
  env.DATABASE_URL = database.href;
  browser = await chromium.launch();
  const apps = [];
  for (const runner of ['east', 'west']) {
    let ready = false;
    const port = await listen(async (req, res) => {
      assert.equal(req.headers.authorization, 'Bearer ' + secret);
      const input = await read(req);
      let result = {};
      if (input.op === 'open') {
        ready = false;
        result = { id: runner };
      }
      if (input.op === 'step') {
        if (input.step === 'click Pickup') ready = true;
        else if (input.step !== 'see Ready' || !ready) res.statusCode = 400;
      }
      if (input.op === 'discover') result = { pending: false, backend: 'uia2', candidates: 1, elapsedMs: 500 };
      if (input.op === 'close') result = { cleanup: 'closed' };
      if (input.op === 'snapshot' || input.op === 'inspect') result = snapshot(ready);
      if (input.op === 'screenshot')
        result = {
          image:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        };
      res.end(JSON.stringify(result));
    });
    apps.push({
      id: runner,
      kind: 'windows',
      runner,
      endpoint: 'http://127.0.0.1:' + port,
      tokenEnv: 'PACK_RUNNER_SAMPLE',
    });
  }
  env.PACK_VISION_PORT = String(
    await listen(async (req, res) => {
      const payload = await read(req);
      assert.ok(payload.messages[0].content[1].image_url.url.startsWith('data:image/png'));
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ answer: 'Try Pickup', selector: 'Pickup' }) } }],
        }),
      );
    }),
  );
  await writeFile(env.PACK_APPS_FILE, JSON.stringify(apps));
  await writeFile(
    env.PACK_TEAM_FILE,
    JSON.stringify([
      { name: 'QA', role: 'manager', tokenEnv: 'PACK_MEMBER_TEST' },
      { name: 'Reader', role: 'viewer', tokenEnv: 'PACK_MEMBER_VIEW' },
    ]),
  );
  await writeFile(
    env.PACK_OUTCOMES_FILE,
    JSON.stringify(
      apps.map((a) => ({
        target: 'app:' + a.id,
        name: 'paid',
        type: 'postgres',
        connectionEnv: 'PACK_OUTCOME_TEST',
        query: "SELECT $1::text='QA-42' AND current_setting('transaction_read_only')='on' AS ok",
      })),
    ),
  );
  await launch('api');
  const dashboard = await launch('dashboard');
  const auth = 'Basic ' + Buffer.from('QA:' + secret).toString('base64');
  async function call(path, body, expect = 200, authorization = auth) {
    const res = await fetch(dashboard + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, expect, data.error);
    return data;
  }
  const target = 'app:east';
  await call('studio', undefined, 401, '');
  await call(
    'intelligence',
    { action: 'inventory', target, sandbox: true },
    403,
    'Basic ' + Buffer.from('Reader:' + env.PACK_MEMBER_VIEW).toString('base64'),
  );
  const page = await browser.newPage({
    httpCredentials: { username: 'QA', password: secret },
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(dashboard);
  await page.waitForSelector('#stats strong');
  await page.click('#moreNav');
  await page.click('nav a[href="#intelligence"]');
  await page.waitForSelector('#intelTarget:not(:disabled) option[value="app:east"]', { state: 'attached' });
  await page.selectOption('#intelTarget', target);
  await page.click('#mapDesktop');
  // Preview interpretation is available in guest sessions without map recording.
  await page.uncheck('#learnPath');
  await page.click('[data-desktop-action=launch]');
  await page.click('#visionPanel summary');
  await page.click('#visionAsk');
  await page.waitForSelector('#visionDraft');
  assert.match(await page.innerText('#visionAnswer'), /Direct image/);
  await page.click('[data-desktop-action=stop-record]');
  await page.waitForURL('**/#builder');
  await page.goto(dashboard + '/#intelligence');
  await page.selectOption('#intelTarget', target);
  await page.click('#mapDesktop');
  await page.check('#learnPath');
  await page.click('[data-desktop-action=launch]');
  await page.click('#routePanel summary');
  assert(await page.isHidden('#visionPanel'));
  assert.equal(await page.locator('#desktopPreview').count(), 0);
  await page.fill('#routeGoal', 'Ready');
  await page.fill('#routeLabels', 'Pickup\nDelivery');
  await page.check('#routeVision');
  await page.click('#runRoute');
  await page.getByText(/Goal text found/).waitFor();
  await page.click('[data-desktop-action=stop-record]');
  const review = page.getByRole('dialog', { name: 'Review Windows inventory' });
  await review.getByText('Share reviewed map').click();
  await page.waitForSelector('#learnReceipt');
  assert.equal(await page.inputValue('#script'), 'click Pickup');
  await page.click('#outcomeTools summary');
  await page.fill('#outcomeRef', 'QA-42');
  await page.locator('#script').press('End');
  await page.click('#insertOutcome');
  assert.match(await page.inputValue('#script'), /outcome paid QA-42/);
  await page.click('#help');
  await page.fill('#guideSearch', 'FlaUI legacy');
  await page.waitForSelector('#guide details[data-topic=windows]:visible');
  await page.fill('#guideSearch', 'xyzUNKNOWN');
  assert.match(await page.innerText('#guideCount'), /No matches/);
  await page.click('#clearGuide');
  assert.ok((await page.locator('#topicPicker option').count()) >= 31);
  await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const info = await call('intelligence', {
    target,
    action: 'contribute',
    note: 'Pickup route',
    author: 'spoof',
  });
  assert.equal(info.contributions.at(-1).author, 'QA');
  assert.ok(info.scan.edges.some((e) => e.label === 'Pickup'));
  const plan = {
    target,
    name: 'Windows ' + randomUUID(),
    agent: 'Local',
    source: 'docs',
    mode: 'standard',
    script: 'choose Pickup / Delivery | see Ready | outcome paid QA-42',
    output: 'JSON',
    limit: 1,
    environment: 'sandbox',
    build: randomUUID(),
    askAgain: true,
  };
  const a = await call('campaigns', plan);
  const b = await call('campaigns', { ...plan, target: 'app:west' });
  await call('campaigns', plan, 409);
  async function until(test) {
    for (let i = 0; i < 100; i++) {
      const state = await call('studio');
      if (test(state)) return state;
      await wait(75);
    }
    throw Error('Timeout waiting for campaign state');
  }
  const state = await until((s) => s.decisions.length === 2);
  await call('supervise', {
    token: state.decisions.find((d) => d.campaign === b.id).token,
    approve: true,
    choice: 0,
  });
  await page.goto(dashboard + '/#detail/' + a.id);
  await page.waitForSelector('#decisionChoice');
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await page.fill('#question', 'Use Pickup for this store');
  await page.click('#askTest');
  await page.getByRole('button', { name: 'Review choice · Pickup' }).click();
  assert.equal(await page.inputValue('#decisionChoice'), '0');
  await page.check('#rememberChoice');
  await page.click('[data-supervise=approve]');
  const passed = (id) => (s) => s.campaigns.some((c) => c.id === id && c.status === 'passed');
  await until((s) => passed(a.id)(s) && passed(b.id)(s));
  const replay = await call('campaigns', { ...plan, askAgain: false });
  await until(passed(replay.id));
  const report = await call('intelligence', {
    target,
    action: 'signal',
    source: 'change',
    reference: 'abc',
    note: 'src/Pickup.js',
  });
  assert.ok(report.events.some((e) => e.kind === 'reuse' && e.campaign === replay.id));
  assert.ok(report.signals.some((s) => s.reference === 'abc' && s.candidates.length));
  assert.deepEqual(errors, []);
  console.log(
    'Mock Windows learning, mobile guide, direct vision, concurrent campaigns, role checks, corrections, PostgreSQL outcome and regression links passed.',
  );
} finally {
  await browser?.close();
  for (const child of children) child.kill();
  for (const server of servers) server.close();
  await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
  await admin.end();
  await rm(root, { recursive: true, force: true });
}
