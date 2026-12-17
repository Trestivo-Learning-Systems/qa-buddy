// Launch only against an isolated database. No live native app, model or external service is contacted.
import pg from 'pg';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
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
  PACK_VIDEO_DIR: join(root, 'videos'),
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
  const blankGoal = 'Open a blank supplier form and stop before saving.';
  const menu = [
    ['F7 Suppliers', 'groupSuppliers', '@id:groupSuppliers'],
    ['F2 Search', 'itemSearch', '@id:itemSearch'],
    ['New...', 'btnNew', 'New...'],
  ];
  let menuStage;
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
      if (input.op === 'discover')
        result = { pending: false, backend: 'uia2', candidates: 1, elapsedMs: 500 };
      if (input.op === 'close') result = { cleanup: 'closed' };
      if (input.op === 'snapshot' || input.op === 'inspect') result = snapshot(ready);
      if (menuStage != null) {
        const stamp = String(menuStage + 1).repeat(64);
        if (input.op === 'navigate') {
          assert.equal(input.navigationStamp, stamp);
          assert.equal(input.step, 'click ' + menu[menuStage][2]);
          menuStage++;
        }
        if (input.op === 'inspect' || input.op === 'snapshot') {
          const [name, automationId, selector] = menu[menuStage] || ['Supplier editor', 'editor', null];
          const partial = menuStage === 0;
          const control = { name, automationId, selector, role: 'button', enabled: true, controlType: 'Button' };
          Object.assign(result, {
            windowToken: String(Math.max(1, menuStage)), windowIdentity: stamp, candidates: menuStage < 2 ? 1 : 2,
            text: name, controls: [control], partial, coverageReasons: partial ? ['opaqueRegion'] : [],
          });
          if (input.op === 'inspect' && selector) {
            result.navigationStamp = stamp;
            result.navigation = [{ ...control, controlType: menuStage < 2 ? 'MenuShortcut' : 'BlankFormLauncher' }];
          }
        }
      }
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
  let booked = false,
    scheduleLabel = 'Schedule';
  const dispatchPort = await listen((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><h1>Dispatch schedule</h1>
      <label for="truck">Vehicle type</label><select id="truck"><option>Choose</option><option>Refrigerated</option></select>
      <button data-testid="dispatch-action" onclick="if(document.querySelector('select').value==='Refrigerated') document.querySelector('p').textContent='${booked ? 'Booking confirmed' : 'No refrigerated trucks available'}'">${scheduleLabel}</button><p></p>`);
  });
  apps.push({ id: 'dispatch', kind: 'web', path: 'http://127.0.0.1:' + dispatchPort + '/' });
  env.PACK_VISION_PORT = String(
    await listen(async (req, res) => {
      const payload = await read(req);
      assert.ok(payload.messages[0].content[1].image_url.url.startsWith('data:image/png'));
      const prompt = payload.messages[0].content[0].text;
      const arrived = prompt.includes('"path":["Pickup"]');
      let advice = arrived
        ? { answer: 'Pickup is ready', evidence: 'Ready', selector: '' }
        : { answer: 'Try Pickup', selector: 'Pickup' };
      if (prompt.includes('"question":"Find pickup status"') && !arrived)
        advice = { answer: 'Which tab?', selector: 'Pickup', evidence: 'Orders' };
      if (prompt.includes(blankGoal)) {
        if (menuStage !== 1) advice = { answer: 'Open', selector: menu[menuStage][2] };
        else if (prompt.includes('"choices":[[1,"F2 Search"]]')) advice = { choice: 1 };
        else advice = { answer: 'Uncertain' };
      }
      if (prompt.includes('"task":{')) {
        const { task, sources, previousSteps, options } = JSON.parse(
          prompt.slice(prompt.indexOf('{"question":')),
        );
        if (booked) assert(sources.some((s) => s.title.includes('Dispatch handbook')));
        if (scheduleLabel !== 'Schedule') assert(previousSteps.some((s) => s.includes('Click Schedule')));
        advice = [
          {
            action: 'fill',
            selector: 'Vehicle type',
            field: 'Vehicle type',
            answer: 'Choose the requested type.',
          },
          {
            action: 'click',
            selector: options.includes('Book truck') ? 'Book truck' : 'Schedule',
            answer: 'Check availability.',
          },
          booked
            ? { action: 'verify', answer: 'Check the booking.' }
            : {
                action: 'stop',
                defect: 'No refrigerated trucks available',
                category: 'unavailable',
                answer: 'Dispatch cannot schedule the requested vehicle type.',
              },
        ][task.path.length];
        if (!booked && !task.path.length && task.hint !== 'Use the vehicle type field')
          advice = { action: 'stop', answer: 'Which field should I use?' };
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(advice) } }],
        }),
      );
    }),
  );
  const reviewerPort = await listen(async (req, res) => {
    const payload = await read(req);
    assert.equal(req.headers.authorization, 'Bearer ' + secret);
    assert.equal(payload.model, 'mock-review');
    assert.equal(payload.reasoning.effort, 'low');
    assert.equal(payload.store, false);
    assert.match(payload.input[0].content[1].image_url, /^data:image/);
    const prompt = payload.input[0].content[0].text;
    if (prompt.includes(blankGoal)) {
      assert.equal(menuStage, 1);
      return res.end(JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }));
    }
    // An uncertain first task step still needs operator clarification.
    if (prompt.includes('"path":[]')) {
      const text = JSON.stringify({ action: 'stop', answer: 'Which field should I use?' });
      return res.end(JSON.stringify({ output: [{ content: [{ type: 'output_text', text }] }] }));
    }
    res.end(
      JSON.stringify({
        output: [
          {
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  action: 'stop',
                  defect: 'No refrigerated trucks available',
                  category: 'unavailable',
                  answer: 'Dispatch cannot schedule the requested vehicle type. Reviewed by fallback.',
                }),
              },
            ],
          },
        ],
      }),
    );
  });
  env.PACK_VISION_KEY_REVIEW = secret;
  env.PACK_VISION_ROUTES = JSON.stringify([
    {
      model: 'mock-review',
      url: 'http://127.0.0.1:' + reviewerPort + '/v1/responses',
      effort: 'low',
      keyEnv: 'PACK_VISION_KEY_REVIEW',
      on: ['exception', 'uncertain'],
    },
  ]);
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
  assert.deepEqual((await call('studio')).issueChannels, {});
  await call('studio/issues', {action:'send', provider:'slack'}, 403,
    'Basic ' + Buffer.from('Reader:' + env.PACK_MEMBER_VIEW).toString('base64'));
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
  menuStage = 0;
  await page.fill('#routeGoal', blankGoal);
  await page.check('#routeVision');
  await page.click('#exploreGoal');
  await page.locator('#routeStatus').filter({ hasText: 'Editor opened' }).waitFor();
  assert.equal(menuStage, 3);
  assert.match(await page.innerText('#routeSources'), /local search review.*proposed navigation/);
  assert.equal(await page.inputValue('#desktopSteps'), '');
  menuStage = undefined;
  await page.fill('#routeGoal', 'Find pickup status');
  await page.click('#exploreGoal');
  await page.getByText(/approve sharing for this route first/).waitFor();
  await page.check('#routeVision');
  await page.click('#exploreGoal');
  await page.waitForSelector('#routeQuestion select');
  assert.equal(await page.inputValue('#desktopSteps'), '');
  const cancellation = page.waitForResponse(r => r.url().endsWith('/record/cancelQuestion'));
  await page.getByRole('button', { name: 'Stop here' }).click();
  assert.equal((await (await cancellation).json()).cancelled, true);
  await page.getByText('Stopped before the next step.').waitFor();
  assert.equal(await page.inputValue('#desktopSteps'), '');
  await page.check('#routeVision');
  await page.click('#exploreGoal');
  await page.selectOption('#routeQuestion select', { label: 'Pickup' });
  await page.getByRole('button', { name: 'Click selected control' }).click();
  await page.getByText(/Possible destination found/).waitFor();
  assert.match(await page.innerText('#routeHistory'), /Opened Pickup/);
  assert.equal(await page.isChecked('#routeVision'), false);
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
  await page.goto(dashboard + '/#desktop');
  await page.check('[name=surface][value=web]');
  await page.selectOption('#desktopPath', 'app:dispatch');
  const videoCheck = process.env.QA_BUDDY_TEST_VIDEO === '1';
  if (videoCheck) {
    await page.selectOption('#desktopVideo', 'matching');
    await page.fill('#desktopVideoMatch', 'no refrigerated');
  }
  await page.check('#learnPath');
  await page.click('[data-desktop-action=launch]');
  await page.locator('#routePanel').evaluate((el) => {
    el.open = true;
  });
  await page.fill('#routeGoal', 'Schedule a refrigerated truck');
  await page.check('#routeVision');
  await page.click('#routePanel details summary');
  await page.fill('#taskData', 'Vehicle type = Refrigerated');
  await page.fill('#taskDestination', 'Dispatch schedule');
  await page.fill('#taskExpected', 'Booking confirmed');
  await page.check('#taskSandbox');
  await page.click('#runTask');
  await page.fill('#routeQuestion input', 'Use the vehicle type field');
  await page.getByRole('button', { name: 'Send hint to AI' }).click();
  await page.getByText(/Click Schedule/, { exact: false }).first().waitFor();
  const firstProposal = await page.textContent('#routeQuestion strong');
  await page.fill('#routeQuestion input', 'Review the schedule button again');
  await page.getByRole('button', { name: 'Send hint to AI' }).click();
  await page.waitForSelector('#routeQuestion strong');
  assert.equal(await page.textContent('#routeQuestion strong'), firstProposal);
  await page.getByRole('button', { name: 'Approve this action' }).click();
  await page.waitForSelector('#taskReport');
  assert.match(
    await page.innerText('#taskFindings'),
    /Availability constraint.*No refrigerated trucks available/,
    await page.innerText('#routeStatus'),
  );
  assert.match(await page.innerText('#routeStatus'), /Dispatch cannot schedule/);
  const download = page.waitForEvent('download');
  await page.click('#taskReport');
  const taskReport = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(taskReport.status, 'exception');
  assert.match(await page.innerText('#routeStatus'), /Reviewed by fallback/);
  assert.match(await page.innerText('#routeSources'), /mock-review.*exception/);
  assert(!JSON.stringify(taskReport).includes(secret));
  assert.equal(taskReport.actions.length, 2);
  const videoReply = page.waitForResponse((r) => r.url().endsWith('/record/stop'));
  await page.click('[data-desktop-action=stop-record]');
  await page.waitForURL('**/#builder');
  if (videoCheck) {
    const { video } = await (await videoReply).json();
    assert.equal(video.state, 'saved');
    assert(video.path.startsWith(env.PACK_VIDEO_DIR));
    assert((await readFile(video.path)).length > 1024);
    await page.waitForSelector('#videoReceipt:visible');
    assert.match(await page.innerText('#videoReceipt'), /session.webm/);
    const decode = spawn('ffmpeg', ['-v', 'error', '-xerror', '-i', video.path, '-f', 'null', '-'], {
      stdio: 'ignore',
    });
    assert.equal((await once(decode, 'close'))[0], 0);
  }
  const dispatch = 'app:dispatch';
  const settings = (await call('research', { target: dispatch, action: 'get' })).settings;
  await call('research', {
    target: dispatch,
    action: 'configure',
    settings,
    documents: [
      { title: 'Dispatch handbook', text: 'Schedule a refrigerated truck from Dispatch schedule.' },
    ],
  });
  booked = true;
  const workflow = async () => {
    const { id } = await call('record/start', { target: dispatch, sandbox: true, learnPath: true });
    const input = {
      id,
      goal: 'Schedule a refrigerated truck',
      approved: true,
      vision: true,
      consent: true,
      task: {
        name: 'Cold storage',
        save: true,
        sandbox: true,
        data: 'Vehicle type = Refrigerated',
        destination: 'Dispatch schedule',
        expected: 'Booking confirmed',
      },
    };
    let state = await call('record/navigate', input);
    assert.equal(state.taskResult.status, 'running', state.guidance);
    input.continueRoute = true;
    input.task = true;
    state = await call('record/navigate', input);
    assert.equal(state.taskResult.status, 'approval');
    state = await call('record/navigate', { ...input, approval: state.taskResult.approval });
    assert.equal(state.taskResult.status, 'running', state.guidance);
    state = await call('record/navigate', input);
    assert.equal(state.taskResult.status, 'passed', state.guidance);
    assert.ok(state.research.references.some((r) => r.source === 'Manual'));
    await call('record/stop', { id });
    assert(state.taskResult.workflow, JSON.stringify(state.research.notices));
    return state.taskResult.workflow;
  };
  assert.equal((await workflow()).state, 'saved');
  scheduleLabel = 'Book truck';
  const proposal = await workflow();
  assert.equal(proposal.state, 'pending');
  assert.deepEqual(proposal.changes, [{ step: 2, before: 'click Schedule', after: 'click Book truck' }]);
  const revisions = async () => (await call('library')).filter((r) => r.name === 'Cold storage');
  assert.equal((await revisions()).length, 1);
  const stale = await workflow();
  await call('research', { action: 'approve', target: dispatch, id: proposal.id });
  await call('research', { action: 'approve', target: dispatch, id: stale.id }, 409);
  await call('research', { action: 'reject', target: dispatch, id: stale.id });
  const [updated, original] = await revisions();
  assert.equal(updated.revision, 2);
  assert.match(updated.script, /click Book truck/);
  assert.match(original.script, /click Schedule/);
  console.log(
    'Verified project manual retrieval, changed-screen reporting, approval, revision history and stale draft rejection.',
  );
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
  scheduleLabel = 'Save';
  const savedPlan = {
    ...plan,
    name: 'Dispatch stable ID',
    target: dispatch,
    script: 'fill Vehicle type = Refrigerated | click Save | see Booking confirmed',
  };
  const library = await call('library', savedPlan);
  const replaySaved = async () => {
    const campaign = await call('campaigns', {
      ...savedPlan,
      library,
      autoHeal: true,
      video: videoCheck ? { mode: 'failures' } : undefined,
    });
    const state = await until((s) => s.campaigns.find((c) => c.id === campaign.id)?.results.length);
    const result = state.campaigns.find((c) => c.id === campaign.id).results[0];
    assert.equal(result.passed, 1, JSON.stringify(result.failures));
    if (videoCheck) assert.equal(result.tests[0].video.state, 'deleted');
    return result;
  };
  await replaySaved();
  scheduleLabel = 'Save changes';
  const recovered = await replaySaved();
  assert.equal(recovered.healed[0].replacement, 'Save changes');
  assert(recovered.proposal);
  await call('research', { target: dispatch, action: 'approve', id: recovered.proposal });
  const revised = (await call('library')).find((r) => r.name === savedPlan.name);
  assert.equal(revised.script, savedPlan.script.replace('click Save', 'click Save changes'));
  assert.equal(revised.revision, 2);
  const a = await call('campaigns', plan);
  const b = await call('campaigns', { ...plan, target: 'app:west' });
  await call('campaigns', plan, 409);
  async function until(test) {
    for (let i = 0; i < 180; i++) {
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
