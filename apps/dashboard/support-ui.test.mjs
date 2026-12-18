import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

test('reviewed supervised capture is frozen and issue updates retain form state', async (t) => {
  const port = 4191;
  const server = spawn(process.execPath, ['apps/dashboard/server.mjs'], {
    env: { ...process.env, DASHBOARD_PORT: String(port) },
  });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(async () => {
    document.documentElement.classList.remove('locked');
    let reports = [];
    window.fetch = async (_, options) => {
      if (options?.method === 'POST') {
        reports = [
          {
            id: '00000000-0000-4000-8000-000000000001',
            title: 'Issue',
            status: 'queued',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ];
        return Response.json({ id: reports[0].id });
      }
      return Response.json({ enabled: true, reports });
    };
    const { renderSupport } = await import('/support.js');
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    await renderSupport(root, { capture: () => 'data:image/png;base64,iVBORw0KGgo=' });
  });
  const heading = page.locator('.support-head');
  assert.equal(await heading.isVisible(), true);
  const notice = await heading.innerText();
  assert.match(notice, /Your notes and any screenshot you choose to attach go to JCA for review with Codex/);
  assert.match(notice, /Use synthetic data only/);
  assert.match(notice, /every five minutes/);
  assert.match(notice, /Updates are installed manually/);
  assert.equal(await page.isChecked('[name=capture]'), false);
  await page.check('[name=capture]');
  assert.equal(await page.locator('.support-preview').isVisible(), true);
  assert.match(await page.locator('.support-preview').getAttribute('src'), /^data:image\/png/);
  await page.fill('[name=title]', 'Issue');
  await page.fill('[name=description]', 'Details');
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('qa-support-status', {
        detail: {
          enabled: true,
          reports: [
            {
              id: '00000000-0000-4000-8000-000000000009',
              title: 'Earlier issue',
              status: 'ready',
              createdAt: '2026-01-01T00:00:00Z',
              release: { version: '0.2.0-beta.4', url: 'https://example.test/release' },
            },
          ],
        },
      }),
    ),
  );
  assert.equal(await page.inputValue('[name=title]'), 'Issue');
  await page.locator('.support-list').getByText('Build ready').waitFor();
  await page.click('button[type=submit]');
  await page.locator('.support-list').getByText('Queued for review').waitFor();
  assert.equal(await page.locator('.support-preview').isVisible(), false);
  assert.equal(await page.locator('button[type=submit]').isEnabled(), true);
  const polling = await page.evaluate(async () => {
    const { startSupportPolling } = await import('/support.js');
    const ready = [];
    const calls = [];
    let tick, delay;
    window.setInterval = (fn, ms) => { tick=fn; delay=ms; };
    const release={version:'0.2.0-beta.5',url:'https://example.test/manual'};
    window.fetch = async (url, options) => {
      calls.push([url,options.method || 'GET']);
      const reports = calls.length===1 ? [] : [{id:'a',title:'A',status:'ready',release}];
      return Response.json({enabled:true,reports,release});
    };
    await startSupportPolling(r=>ready.push(r.id));
    await tick();
    await tick();
    return {delay,ready,methods:calls.map(c=>c[1]),sameDevice:new Set(calls.map(c=>c[0])).size};
  });
  assert.deepEqual(polling,{delay:300000,ready:['a'],methods:['GET','GET','GET'],sameDevice:1});
});
