import { signInForCheck } from './dashboard-login.mjs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const url = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
assert(
  process.env.GITHUB_ACTIONS === 'true' || process.env.QA_BUDDY_DISPOSABLE === '1',
  'Use a disposable test database. This exercise creates demo history.',
);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await signInForCheck(page, url);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(12000);
const capture = async (name) => {
  if (process.env.QA_BUDDY_CAPTURE)
    await page.screenshot({ path: 'artifacts/' + name + '.png', fullPage: true });
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      name + ' overflow at ' + width,
    );
  }
};
try {
  await page.goto(url);
  await page.locator('[data-new]').first().click();
  await page.getByRole('radio', { name: /Documentation/i }).check();
  await page.locator('textarea[name=docs]').fill('edge: absent Error');
  await page.locator('#setup [name=mode]').selectOption('both');
  await page.locator('#testOptions summary').click();
  await page.locator('[name=test-a11y]').check();
  await page.locator('[name=test-performance]').check();
  await page.locator('[name=test-api]').check();
  await capture('beta-conditions');
  await page.locator('#setup button:not([type=button])').last().click();
  await page.getByRole('button', { name: /choose delivery/i }).click();
  await page
    .locator('#error')
    .filter({ hasText: /standard/i })
    .waitFor();
  await page
    .locator('#script')
    .fill('see Pack Coffee Co.\napi GET /api/items | status 200\nedge: absent Error');
  await page.getByRole('button', { name: /choose delivery/i }).click();
  await page.locator('#coveragePreview').filter({ hasText: '5 checks' }).waitFor();
  await page.locator('#buildDetails summary').click();
  await page.locator('[name=build]').fill('beta-2');
  await page.locator('[name=environment]').fill('staging');
  await page.locator('[name=commit]').fill('b12ab3');
  await capture('beta-build');
  await page.getByRole('button', { name: /run campaign/i }).click();
  await page.locator('#detail .gate-panel.ready').waitFor();
  await capture('beta-release');
  const id = new URL(page.url()).hash.split('/')[1];
  const item = await (await page.request.get(url + '/api/campaigns/' + id)).json();
  assert.equal(item.results[0].passed, 5);
  assert.equal(item.release.build, 'beta-2');
  assert.equal(item.results[0].release.underlying, 'ready');
  assert.ok(item.results[0].tests[0].quality.performance);
  await page.locator('#detail a[href^="#result"]').first().click();
  await page.locator('.run-overview').waitFor();
  await capture('beta-run');
  assert.deepEqual(errors, []);
  console.log('Release workflow verified with 5 checks at 3 viewport widths.');
} catch (error) {
  console.error(errors, (await page.innerText('body')).slice(0, 1200));
  throw error;
} finally {
  await browser.close();
}
