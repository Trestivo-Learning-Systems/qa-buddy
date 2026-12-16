// Allow smoke checks to use a disposable, already activated local workspace.
export async function signInForCheck(page, dashboard) {
  const username = process.env.QA_BUDDY_TEST_USER;
  if (!username) return;
  const url = new URL(dashboard);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw Error('Use a local test dashboard.');
  const response = await page.request.post(new URL('/api/account/login', url).href, {
    data: { username, password: process.env.QA_BUDDY_TEST_PASSWORD },
    maxRedirects: 0,
  });
  if (!response.ok() || !(await response.json()).signedIn)
    throw Error('Activate the test account before running this check.');
}
