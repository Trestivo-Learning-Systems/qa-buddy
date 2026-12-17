import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('optional channel replies stay inert until reviewed and submitted as a dashboard hint', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(3500);
  await page.setContent('<section id="question"></section>');
  const source = await readFile(new URL('./clarification.js', import.meta.url), 'utf8');
  await page.addScriptTag({ type: 'module', content: source + '\nwindow.askOperator = askOperator;' });
  await page.waitForFunction(() => window.askOperator);
  await page.evaluate(() => {
    window.sent = [];
    const api = async (path, body) => {
      window.sent.push(body);
      return body.action === 'send'
        ? { sent: true }
        : { sent: true, replies: [{ author: 'Developer', text: '<img src=x> Try Operations' }] };
    };
    const controller = new AbortController();
    window
      .askOperator(
        document.querySelector('#question'),
        api,
        { slack: 'CEXAMPLE', teams: '19:test@thread.tacv2' },
        { id: 'example', options: [], proposal: 'Click Schedule' },
        true,
        controller.signal,
      )
      .then((answer) => {
        window.answer = answer;
      });
  });
  await page.click('summary');
  await page.getByLabel('Message for Microsoft Teams').fill('Which tab?');
  await page.getByText('Send to Microsoft Teams').click();
  await page.getByRole('button', { name: 'Check replies' }).last().click();
  await page.getByText('Copy into hint for review').click();
  assert.equal(await page.locator('img').count(), 0);
  assert.equal(await page.inputValue('input'), '<img src=x> Try Operations');
  assert.equal(await page.evaluate(() => window.answer), undefined);
  assert.deepEqual(await page.evaluate(() => window.sent.map((m) => m.provider)), ['teams', 'teams']);
  await page.getByText('Send hint to AI').click();
  assert.deepEqual(await page.evaluate(() => window.answer), {
    id: 'example',
    hint: '<img src=x> Try Operations',
  });
});
