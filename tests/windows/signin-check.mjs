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
  await context.route(/^https?:\/\//, (route) =>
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
  async function diagnostics(pattern) {
    await popup.reload();
    await popup.locator('#events').filter({ hasText: pattern }).waitFor({ state: 'attached', timeout: 3000 });
    const events = await popup.innerText('#events');
    for (const secret of [account, client, 'https:', 'ciamlogin.com', 'client_id', 'login_hint'])
      assert(!events.toLowerCase().includes(secret));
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
  const other = '<button type="button">Use another account</button>';
  const alternate = '<button type="button" aria-label="Sign in as ' + account + '">Test identity</button>';
  await arm(host);
  await diagnostics('No picker script');
  await check(byId, alternate + other);
  await diagnostics('Request rejected');
  await check(external, alternate + other + tile(account));
  await diagnostics('Multiple matching');
  await check(external, alternate + other + '<input type="password">');
  await diagnostics('Challenge');
  await check(external, '<button type="button">Remove ' + account + '</button>' + other);
  await diagnostics('Picker container recognized');
  await check(external, '</main><section>' + alternate + '</section><main>');
  await diagnostics('outside a recognized picker container');
  await check(external, '</main><section>' + tile('other@example.test') + '</section><main>');
  await diagnostics('no unique account label');
  await check(external, '<div role="button">' + account + '<button type="button">More</button></div>');
  await diagnostics('nested controls');
  await check(external, '<a href="#">' + alternate + '</a>' + other);
  await diagnostics('nested controls');
  await check(external, '<div role="button" aria-label="wrong-' + account + '">Other</div>' + other);
  const wrapped = (heading, extra = '') =>
    '</main><section>' +
    heading +
    '<div><div>' +
    alternate +
    '</div></div>' +
    extra +
    '<div>' +
    other +
    '</div></section><main>';
  const pickerHeading = '<h1>Pick an account</h1>';
  await check(external, wrapped('<h1>Manage accounts</h1>'));
  await check(external, wrapped('<h1 hidden>Pick an account</h1>'));
  await check(external, wrapped(pickerHeading, '<h2>Other options</h2>'));
  await check(external, wrapped(pickerHeading, '<input type="password">'));
  await diagnostics('Challenge');
  await check(external, wrapped(pickerHeading, tile(account)));
  await diagnostics('Multiple matching');
  await check(external, wrapped(pickerHeading), ['Test identity']);
  await check(external, wrapped(pickerHeading));
  await arm(host);
  await check(external, wrapped(pickerHeading).replace(other, '<a href="#">Use another account</a>'), [
    'Test identity',
  ]);
  await arm(host + '/' + tenantId);
  await check(byId, wrapped('<div role="heading">Choose an account</div>'), ['Test identity']);
  await arm(host);
  const byLabel = '<button type="button" aria-labelledby="identity">Choose</button>' + other;
  await check(
    external,
    '<span id="identity">' + account + '</span>' + byLabel.replace('Choose', 'other@example.test'),
  );
  await check(external, '<span id="identity">' + account + '</span>' + byLabel, ['Choose']);
  await diagnostics('One selection sent');
  await diagnostics('Picker container and one account label matched');
  await arm(host);
  await check(external, '</main><section>' + alternate + other + '</section><main>', ['Test identity']);
  await diagnostics('One selection sent');
  await check(external, alternate + other);
  await arm(host);
  markup = '';
  await fake.bringToFront();
  await fake.goto(external);
  await fake.waitForTimeout(300);
  await popup.bringToFront();
  await fake.evaluate(
    () =>
      (document.querySelector('main').innerHTML =
        '<button type="button" aria-label="tester@example.test">Choose test account</button>'),
  );
  await popup.waitForTimeout(650);
  await diagnostics('focus');
  assert.deepEqual(await fake.evaluate(() => window.clicked), []);
  await fake.bringToFront();
  await fake.waitForFunction(() => window.clicked.length === 1, undefined, { timeout: 4000 });
  await arm(host);
  markup = '';
  await fake.bringToFront();
  await fake.goto(external);
  await fake.evaluate(() => {
    const holder = document.querySelector('main');
    holder.removeAttribute('id');
    setTimeout(() => {
      holder.innerHTML =
        '<div role="button" data-testid="account-tile">tester@example.test</div>' +
        '<button type="button">Use another account</button>';
    }, 16000);
  });
  await fake.waitForTimeout(400);
  await diagnostics('layout not recognized');
  await fake.waitForFunction(() => window.clicked.length === 1, undefined, { timeout: 21000 });
  assert.deepEqual(await fake.evaluate(() => window.clicked), [account]);
  await arm(host);
  await worker.evaluate(async () => {
    const { grant } = await chrome.storage.session.get('grant');
    await chrome.storage.session.set({ grant: { ...grant, until: Date.now() + 1400 } });
  });
  await check(external, '<div>Unknown</div>');
  await fake.waitForTimeout(1200);
  await diagnostics('timed out');
  await popup.click('#cancel');
  await popup.locator('#status').filter({ hasText: 'Disarmed' }).waitFor();
  assert.equal(await popup.locator('#events li').count(), 0);
  console.log(
    channel,
    'extension passed workforce/CIAM, alternate and delayed buttons, focus, diagnostics, challenge, duplicate, timeout, replay and disarm checks.',
  );
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
