import { signInForCheck } from './dashboard-login.mjs';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const dashboard = process.env.PACK_DASHBOARD_URL ?? 'http://127.0.0.1:4175';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await signInForCheck(page, dashboard);
page.setDefaultTimeout(15_000);

try {
  await page.goto(dashboard);
  await page.getByRole('button', { name: /skip introduction/i }).click();
  await page.reload();
  await page.waitForSelector('#stats strong');
  assert.equal(await page.isVisible('#welcome'), false);
  await page.click('#help');
  await page.click('#replay');
  await page.getByRole('button', { name: /start demo/i }).click();
  await page.getByRole('radio', { name: /documentation/i }).check();
  await page.getByLabel(/requirements/i).fill('absent Pack Coffee Co.');
  await page.click('#help');
  await page.getByLabel('Search guide').fill('PACK_CALLBACK_TOKEN');
  assert.match(await page.locator('#guide details:visible summary').innerText(), /webhook/i);
  await page.click('#closeGuide');
  assert.equal(await page.getByLabel(/requirements/i).inputValue(), 'absent Pack Coffee Co.');
  await page.getByLabel(/coverage/i).selectOption('standard');
  await page.getByRole('button', { name: /draft checks/i }).click();
  await page.getByRole('button', { name: /choose delivery/i }).click();
  await page.getByRole('checkbox', { name: /retest until fixed/i }).check();
  await page.getByRole('button', { name: /run campaign/i }).click();

  await page.getByRole('heading', { name: /verify the next build/i }).waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /download json/i }).click(),
  ]);
  assert.match(download.suggestedFilename(), /jca-qa-buddy-.*\.json/);

  await page.getByRole('button', { name: /stop loop/i }).click();
  await page.locator('#detail').getByText('stopped', { exact: true }).waitFor();
  await page.getByRole('button', { name: /reuse plan/i }).click();
  await page.getByRole('heading', { name: /new campaign/i }).waitFor();
  assert.equal(await page.getByLabel(/scenarios/i).inputValue(), 'absent Pack Coffee Co.');
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'mobile UI overflows horizontally',
  );
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await page.locator('.report-metrics').waitFor();
  await page.locator('.report-filters select[name=days]').selectOption('7');
  await page.getByRole('button', { name: 'Refresh report' }).click();
  await page
    .locator('.report-hero')
    .getByText(/last 7 days/i)
    .waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('.report-runs a').first().click();
  await page.locator('.run-check').first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const [xml] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download JUnit XML' }).click(),
  ]);
  assert.match(xml.suggestedFilename(), /\.xml$/);
  await page.getByRole('link', { name: /back to reports/i }).click();
  await page
    .locator('.report-hero')
    .getByText(/last 7 days/i)
    .waitFor();
  console.log('Studio smoke check passed.');
} finally {
  await browser.close();
}
