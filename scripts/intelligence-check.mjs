import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { signInForCheck } from './dashboard-login.mjs';

const dashboard = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
const target = 'http://127.0.0.1:4578/';
let unsafe = 0,
  variant = 'A',
  bad = false;
const app = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  if (req.url === '/delete' || req.method !== 'GET') unsafe++;
  if (req.url === '/help') return res.end('<h1>Help</h1><a href="/details">More details</a>');
  if (req.url === '/details') return res.end('<h1>Details</h1>');
  res.end(`<h1>Shipping</h1>
    <a href="/help">Help</a><a href="/delete">Delete</a><a href="https://example.org">External</a>
    <input type="password" value="private-field">
    <button type="button" id="pickup${variant}" onclick="document.querySelector('p').textContent='${bad ? 'Unavailable' : 'Ready at store'}'">Pickup</button>
    <button type="button" id="delivery" onclick="document.querySelector('p').textContent='Ready for delivery'">Delivery</button>
    <button type="button" id="east" onclick="document.querySelector('p').textContent='East'">Select</button>
    <button type="button" id="west" onclick="document.querySelector('p').textContent='West'">Select</button>
    <button type="button" id="blue">Blue</button><button type="button" id="red">Red</button>
    <p></p>`);
}).listen(4578, '127.0.0.1');
await once(app, 'listening');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await signInForCheck(page, dashboard);
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
async function api(path, body) {
  const res = await page.request.fetch(
    dashboard + '/api/' + path,
    body ? { method: 'POST', headers: { 'content-type': 'application/json' }, data: body } : {},
  );
  const data = await res.json();
  assert.ok(res.ok, data.error);
  return data;
}
const report = (action = 'report', args = {}) => api('intelligence', { target, action, ...args });
const name = 'Shipping ' + Date.now();
const plan = {
  target,
  name,
  agent: 'Local',
  source: 'docs',
  mode: 'standard',
  script: 'choose Pickup / Delivery | see Ready',
  output: 'JSON',
  limit: 1,
};
async function completed(id) {
  for (let i = 0; i < 90; i++) {
    const item = (await api('studio')).campaigns.find((c) => c.id === id);
    if (!['testing', 'reporting'].includes(item.status)) return item;
    await wait(150);
  }
  throw Error('Campaign did not finish');
}
async function decide(item, choice, remember) {
  await page.goto(dashboard + '/#detail/' + item.id);
  await page.selectOption('#decisionChoice', String(choice));
  if (remember) await page.check('#rememberChoice');
  await page.fill('#decisionNote', remember ? 'Use the approved sandbox route' : 'Single exception');
  await page.click('[data-supervise=approve]');
  return completed(item.id);
}
try {
  const scan = await report('scan', { limit: 3, sandbox: true });
  assert.deepEqual(
    scan.scan.screens.map((s) => s.path),
    ['/', '/help', '/details'],
  );
  assert.equal(scan.scan.edges.filter((e) => !e.unverified).length, 2);
  assert.equal(unsafe, 0);
  assert.ok(!JSON.stringify(scan).includes('private-field'));
  const library = await api('library', plan);
  const run = (askAgain = false) => api('campaigns', { ...plan, library, askAgain });
  const a = await decide(await run(), 0, true);
  assert.equal(a.status, 'passed', a.error);
  const b = await completed((await run()).id);
  assert.equal(b.status, 'passed', b.error);
  const c = await decide(await run(true), 1, false);
  assert.equal(c.status, 'passed');
  const d = await completed((await run()).id);
  assert.equal(d.status, 'passed');
  const ambiguous = await api('campaigns', { ...plan, script: 'click Select | see West', adaptive: true });
  assert.equal((await decide(ambiguous, 1, false)).status, 'passed');
  const branched = { ...plan, script: 'choose Pickup / Delivery | choose Blue / Red | see Ready' };
  const branchLibrary = await api('library', branched);
  for (const first of [0, 1]) {
    const branch = await api('campaigns', { ...branched, library: branchLibrary });
    await page.goto(dashboard + '/#detail/' + branch.id);
    await page.selectOption('#decisionChoice', String(first));
    await page.click('[data-supervise=approve]');
    await page.locator('#decisionForm strong').filter({ hasText: 'choose Blue / Red' }).waitFor();
    await page.selectOption('#decisionChoice', '1');
    if (!first) {
      await page.check('#rememberChoice');
      await page.fill('#decisionNote', 'Red applies only after Pickup');
    }
    await page.click('[data-supervise=approve]');
    assert.equal((await completed(branch.id)).status, 'passed');
  }
  const data = await report();
  assert.equal(data.defaults.find((r) => r.campaign === a.id).selected, 'Pickup');
  assert.equal(data.events.find((e) => e.kind === 'reuse' && e.campaign === d.id).selected, 'Pickup');
  assert.equal(data.rules.filter((r) => r.note === name).length, 0);
  variant = 'B';
  bad = true;
  const failed = await decide(await run(), 0, true);
  assert.equal(failed.status, 'failed');
  const evidence = await report();
  assert.ok(!evidence.defaults.some((r) => r.campaign === failed.id));
  const flow = evidence.workflows.find((w) => w.observations.some((o) => o.campaign === failed.id));
  const riskReference = name + ' risk';
  await report('signal', { source: 'change', reference: riskReference, note: 'Shipping pickup readiness' });
  const linked = await report('confirmSignal', { source: 'change', reference: riskReference, flow: flow.flow });
  assert.ok(linked.signalLinks.some((link) => link.reference === riskReference && link.flow === flow.flow));
  const unlinked = await report('revokeSignal', { source: 'change', reference: riskReference, flow: flow.flow });
  assert.ok(!unlinked.signalLinks.some((link) => link.reference === riskReference && link.flow === flow.flow));
  assert.ok(unlinked.signalHistory.some((item) => item.kind === 'revokeSignalLink' && item.reference === riskReference));
  const observation = flow.observations.find((o) => o.campaign === failed.id);
  await report('defect', { reference: name, observation: observation.id, outcome: 'caught' });
  await report('defect', { reference: name + ' escape', outcome: 'escaped' });
  const approved = await report('rule', { flow: flow.flow, approved: true, note: name });
  assert.ok(approved.rules.some((r) => r.note === name));
  assert.equal(approved.metrics.length, 8);
  assert.equal(approved.metrics.at(-1).value, 50);
  const checkpoint = await report('checkpoint');
  assert.ok(checkpoint.history.length);
  const memory = data.defaults.find((r) => r.campaign === a.id);
  const revoked = await report('revoke', { scope: memory.scope });
  assert.ok(!revoked.defaults.some((r) => r.scope === memory.scope));
  await page.goto(dashboard + '/#intelligence');
  await page.waitForSelector('#intelTarget:not(:disabled)');
  await page.selectOption('#intelTarget', target);
  await page
    .locator('#intelBody')
    .getByText('Shipping', { exact: true })
    .first()
    .waitFor({ state: 'attached' });
  assert.equal(await page.locator('.knowledgeMetrics article').count(), 8);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download handbook' }).click();
  assert.equal((await download).suggestedFilename(), 'application-handbook.md');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByText('Create a test from a mapped route', { exact: true }).click();
  await page.getByLabel('Mapped destination').selectOption('/details');
  await page.getByPlaceholder('Expected visible text').fill('Intended outcome');
  await page.getByRole('button', { name: 'Draft route test' }).click();
  await page.waitForSelector('#review');
  assert.equal(await page.inputValue('#script'), 'click Help | click More details | see Intended outcome');
  assert.deepEqual(errors, []);
  console.log(
    'Discovery, scoped defaults, exceptions, failure isolation, rule approval, metrics and handbook passed.',
  );
} catch (e) {
  console.error(errors, (await page.innerText('body')).slice(0, 1000));
  throw e;
} finally {
  app.close();
  await browser.close();
}
