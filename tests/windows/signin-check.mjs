// Exercise the actual unpacked extension. All HTTP traffic is intercepted.
// No live provider, native credentials, browser login state or tenant required.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const extension = resolve(process.argv[2] || 'infra/windows/signin');
const channel = process.argv[3] || 'chromium';
const profile = await mkdtemp(join(tmpdir(), 'qa-picker-'));
const account = 'tester@example.test';
const client = '12345678-1111-2222-3333-444444444444';
const authority = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize';
const params = new URLSearchParams({
  client_id: client,
  redirect_uri: 'http://localhost:54321/',
  response_type: 'code',
  code_challenge_method: 'S256',
  code_challenge: 'a'.repeat(43),
  prompt: 'select_account',
});
const tile = (email) => '<div class="table" role="button"><span>' + email + '</span></div>';
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel,
    headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 12000 }));
  const popup = context.pages()[0];
  await popup.goto(new URL('popup.html', worker.url()).href);
  const fake = await context.newPage();
  const url = authority + '?' + params;
  let markup;
  await context.route('**/*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body:
        '<!doctype html><body><main id="tilesHolder">' +
        markup +
        '</main><script>' +
        'window.clicked = []; document.addEventListener("click", e => clicked.push(e.target.textContent));' +
        '</script></body>',
    }),
  );
  async function check(target, content, expected = []) {
    markup = content;
    await fake.bringToFront();
    await fake.goto(target);
    if (expected.length)
      await fake.waitForFunction(() => window.clicked.length > 0, undefined, { timeout: 4000 });
    await fake.waitForTimeout(550);
    assert.deepEqual(await fake.evaluate(() => window.clicked), expected);
  }
  async function arm(tenant = 'organizations', valid = true) {
    await popup.bringToFront();
    await popup.fill('[name=client]', client);
    await popup.fill('[name=tenant]', tenant);
    await popup.fill('[name=account]', account);
    // Wait for this submission, even when the previous message was identical.
    await popup.locator('#status').evaluate((element) => (element.textContent = ''));
    await popup.getByText('Arm next sign-in').click();
    await popup
      .locator('#status')
      .filter({ hasText: valid ? 'Armed once' : 'Disarmed' })
      .waitFor({ timeout: 3000 });
  }
  await check(url, tile(account));
  await arm();
  await check(url.replace('login.microsoftonline.com', 'example.test'), tile(account));
  await check(url.replace('organizations', 'common'), tile(account));
  await check(url.replace(client, '00000000-1111-2222-3333-444444444444'), tile(account));
  await check(url + '&client_id=' + client, tile(account));
  await check(url.replace('localhost', 'example.test'), tile(account));
  await check(url.replace('S256', 'plain'), tile(account));
  await check(url + '&login_hint=other%40example.test', tile(account));
  await check(url, tile(account) + tile(account));
  await check(url, '</main>' + tile(account) + '<main>');
  await check(url, tile(account) + '<input type="text">');
  await check(url, tile('other@example.test'));
  await check(url, tile(account) + '<input type="password">');
  await check(url, '<button>Accept</button><div>' + account + '</div>');
  await check(url, tile(account) + '<button type="submit">Accept</button>');
  await check(url + '&prompt=consent', tile(account));
  await check(url.replace('select_account', 'consent'), tile(account));
  await check(url.replace('54321', '80'), tile(account));
  await check(url, tile('other@example.test') + tile(account), [account]);
  await check(url, tile(account));
  await arm();
  await worker.evaluate(async () => {
    const { grant } = await chrome.storage.session.get('grant');
    await chrome.storage.session.set({ grant: { ...grant, until: Date.now() - 1 } });
  });
  await check(url, tile(account));
  await arm();
  await popup.click('#cancel');
  await popup.locator('#status').filter({ hasText: 'Disarmed' }).waitFor();
  await check(url, tile(account));
  const host = 'contoso.ciamlogin.com';
  const domain = 'contoso.onmicrosoft.com';
  const tenantId = '11111111-2222-3333-4444-555555555555';
  const external = url.replace('login.microsoftonline.com/organizations', host + '/' + domain);
  const byId = external.replace(domain, tenantId);
  await arm(domain);
  await check(external, tile(account));
  await arm('https://Contoso.ciamlogin.com/');
  assert((await popup.innerText('#status')).includes(host + '/' + domain));
  await check(external.replace(host, 'login.microsoftonline.com'), tile(account));
  await check(external.replace(host, 'another.ciamlogin.com'), tile(account));
  await check(external.replace(host, 'sub.' + host), tile(account));
  await check(external.replace(host, host + '.example.test'), tile(account));
  await check(external.replace(host, host + ':8443'), tile(account));
  await check(external.replace(domain, 'another.onmicrosoft.com'), tile(account));
  await check(byId, tile(account));
  await check(external.replace(client, tenantId), tile(account));
  await check(external.replace('S256', 'plain'), tile(account));
  await check(external, tile(account) + '<input type="password">');
  await check(external, tile(account), [account]);
  await check(external, tile(account));
  await arm(host + '/' + tenantId);
  await check(byId.replace(tenantId, client), tile(account));
  await check(external, tile(account));
  await check(byId, tile(account), [account]);
  await arm('https://' + host + '/' + domain);
  await check(external, tile(account), [account]);
  await arm(host);
  for (const invalid of [
    'ciamlogin.com',
    'http://' + host,
    'https://' + host + ':8443',
    'sub.' + host,
    host + '.example.test',
    host + '/another.onmicrosoft.com',
    host + '/common',
    host + '/?client_id=' + client,
    'https://user@' + host,
    'https://example.test/' + tenantId,
  ])
    await arm(invalid, false);
  await check(external, tile(account));
  console.log(
    channel,
    'extension passed workforce and CIAM authority, one-time selection, scope, challenge, replay, expiry and disarm checks.',
  );
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
