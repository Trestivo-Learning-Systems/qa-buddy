import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';

const dashboard = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
const requests = [];
const mock = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body).messages[0].content);
  const content = JSON.stringify({
    answer: 'Check that the cart is available.',
    proposal: 'available Add to cart',
  });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
}).listen(4576, '127.0.0.1');
await once(mock, 'listening');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.setDefaultTimeout(9000);
try {
  await page.goto(dashboard);
  await page.waitForSelector('#stats strong');
  await page.click('#workspace [data-new]');
  await page.selectOption('#setup [name=mode]', 'standard');
  await page.selectOption('#setup [name=execution]', 'supervised');
  await page.click('#manual');
  const draft =
    'fill Name = PrivateSample | click Save | see Done\nclick Pay | see Thanks\navailable Sign in\navailable Checkout\navailable Refund\navailable Admin';
  await page.fill('#script', draft);
  await page.getByRole('button', { name: /Testing gaps · 5/ }).click();
  await page.waitForSelector('#builderGaps .gapRow:nth-of-type(6)');
  assert.equal(await page.locator('#builderGaps .gapRow').count(), 5);
  assert.equal(requests.length, 0);
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await page.selectOption('#advisorProvider', 'Savant');
  await page.fill('#question', 'Which checkout control should I check?');
  await page.click('#askTest');
  await page.waitForFunction(() => document.querySelector('#proposal').value === 'available Add to cart');
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].includes('PrivateSample'));
  assert.equal(await page.inputValue('#script'), draft);
  await page.click('#applyProposal');
  await page.waitForSelector('#advisor', { state: 'hidden' });
  assert.equal(await page.inputValue('#script'), draft + '\navailable Add to cart');
  await page.fill('#script', 'available Add to cart');
  await page.locator('#review button').filter({ hasText: 'Choose delivery' }).click();
  await page.locator('#delivery button').filter({ hasText: 'Run campaign' }).click();
  await page.waitForSelector('#detail [data-supervise=approve]');
  await page.locator('#detailGaps').getByRole('button', { name: 'Ask AI' }).click();
  await page.fill('#question', 'What is the current step?');
  await page.click('#askTest');
  await page
    .locator('#conversation')
    .getByText(/Waiting for your decision/)
    .waitFor();
  await page.locator('#liveStep button').filter({ hasText: 'Approve step' }).click();
  await page
    .locator('#detail .row .badge')
    .filter({ hasText: /passed/i })
    .waitFor();
  await page.click('#closeAdvisor');
  await page.locator('#detail a[href^="#result/"]').first().click();
  await page.waitForSelector('#resultGaps button');
  await page.getByRole('button', { name: 'Pin as baseline', exact: true }).click();
  await page.getByRole('button', { name: 'Unpin baseline', exact: true }).waitFor();
  await page.locator('#resultGaps').getByRole('button', { name: 'Ask AI' }).click();
  await page.fill('#question', 'Add: see Coffee beans');
  await page.click('#askTest');
  await page.click('#applyProposal');
  await page.waitForSelector('#review');
  assert.equal(await page.inputValue('#script'), 'available Add to cart\nsee Coffee beans');
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
  console.log('Five-gap limit, AI provider, manual review, supervised approval and follow-up draft passed.');
} catch (error) {
  console.error(errors, (await page.innerText('body')).slice(-1200));
  throw error;
} finally {
  await browser.close();
  mock.close();
}
