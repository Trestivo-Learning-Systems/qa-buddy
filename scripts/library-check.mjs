import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const dashboard = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.setDefaultTimeout(8000);
const name = 'Library smoke ' + Date.now();
const discovery = [];
page.on('request', (req) => {
  if (/\/api\/(learn$|knowledge\/learn)/.test(req.url())) discovery.push(req.url());
});
try {
  await page.goto(dashboard + '/#library');
  await page.waitForSelector('#savedTests :is(.empty, .entry)');
  await page.click('#library [data-new]');
  await page.fill('#setup [name=name]', name);
  await page.selectOption('#setup [name=mode]', 'standard');
  await page.click('#manual');
  await page.fill('#script', 'available {{control}}');
  await page.locator('#libraryTools summary').click();
  await page.fill('#parameters', '{"control":"Add to cart"}');
  await page.reload();
  await page.click('a[href="#library"]');
  await page.click('#restoreDraft button');
  assert.equal(await page.inputValue('#script'), 'available {{control}}');
  await page.click('#saveTest');
  await page.locator('#saveStatus').filter({ hasText: 'revision 1' }).waitFor();
  await page.fill('#script', 'click {{control}} | see $13.75');
  await page.click('#saveTest');
  await page.locator('#saveStatus').filter({ hasText: 'revision 2' }).waitFor();
  for (const revision of [1, 2, 2]) {
    await page.click('a[href="#library"]');
    await page.fill('#librarySearch', name);
    await page.check('#olderTests');
    await page
      .locator('#savedTests article')
      .filter({ hasText: name + ' · v' + revision })
      .locator('button')
      .click();
    assert.equal(await page.inputValue('#setup [name=mode]'), 'standard');
    await page.locator('#review button').filter({ hasText: 'Choose delivery' }).click();
    await page.waitForSelector('#delivery');
    assert.equal(
      await page.textContent('#resolvedSteps'),
      revision === 1 ? 'available Add to cart' : 'click Add to cart | see $13.75',
    );
    await page.locator('#delivery button').filter({ hasText: 'Run campaign' }).click();
    await page
      .locator('#detail .row .badge')
      .filter({ hasText: /passed/i })
      .waitFor();
    assert.match(await page.innerText('#detail'), new RegExp('library-\\d+-v' + revision));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await page.click('a[href="#library"]');
  await page
    .locator('#savedTests article')
    .filter({ hasText: name + ' · v1' })
    .locator('button')
    .click();
  await page.selectOption('#workflow', { label: name + ' · v1' });
  await page.evaluate(() => {
    const editor = document.querySelector('#script');
    editor.setSelectionRange(editor.value.length, editor.value.length);
  });
  await page.click('#insertWorkflow');
  await page.fill('#expectedText', 'Coffee beans');
  await page.click('#reopen');
  assert.equal(
    await page.inputValue('#script'),
    'available {{control}} | available Add to cart | reload | see Coffee beans',
  );
  await page.locator('#review button').filter({ hasText: 'Choose delivery' }).click();
  await page.locator('#delivery button').filter({ hasText: 'Run campaign' }).click();
  await page
    .locator('#detail .row .badge')
    .filter({ hasText: /passed/i })
    .waitFor();
  assert.doesNotMatch(await page.innerText('#detail'), /Saved test · library-/);
  assert.deepEqual(discovery, []);
  console.log('Draft recovery, revision history and three local replays passed.');
} catch (error) {
  console.error((await page.innerText('body')).slice(0, 800));
  throw error;
} finally {
  await browser.close();
}
