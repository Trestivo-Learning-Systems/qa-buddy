// No native port, cookies, tab enumeration or credential API. Only the browser
// supplies the sender URL. Never persist it, forward it or put it in diagnostics.
const api = globalThis.browser || chrome;
const store = api.storage.session;
const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const normalize = (s) =>
  String(s || '')
    .trim()
    .toLowerCase();
function valid({ tenant, client, account }) {
  return (
    guid.test(client) &&
    tenant.length <= 180 &&
    (guid.test(tenant) || /^(?:organizations|common|consumers|[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.test(tenant)) &&
    account.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)
  );
}

function authorized(sender, settings) {
  if (sender.frameId !== 0 || !sender.tab?.active || sender.tab.incognito) return false;
  const url = new URL(sender.url);
  if (
    url.origin !== 'https://login.microsoftonline.com' ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname.toLowerCase() !== '/' + settings.tenant + '/oauth2/v2.0/authorize'
  )
    return false;
  const get = (key) => {
    const entries = url.searchParams.getAll(key);
    if (entries.length > 1) throw Error();
    return entries[0] || '';
  };
  // Only authorization-code requests with PKCE and a desktop loopback callback.
  const hint = get('login_hint');
  const redirect = get('redirect_uri');
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}\/?$/i.test(redirect)) return false;
  return (
    Number(new URL(redirect).port) >= 1024 &&
    get('response_type') === 'code' &&
    normalize(get('client_id')) === settings.client &&
    (!hint || normalize(hint) === settings.account) &&
    get('code_challenge_method') === 'S256' &&
    /^[\w-]{43}$/.test(get('code_challenge')) &&
    ['', 'select_account'].includes(get('prompt'))
  );
}

async function handle(request, sender) {
  if (!store || sender.id !== api.runtime.id) return null;
  const { grant } = await store.get('grant');
  const now = Date.now();
  if (sender.url === api.runtime.getURL('popup.html')) {
    if (request.action === 'cancel') {
      await store.remove('grant');
      return { status: 'Disarmed. Settings cleared.' };
    }
    if (request.action === 'arm') {
      const settings = {
        tenant: normalize(request.tenant),
        client: normalize(request.client),
        account: normalize(request.account),
      };
      await store.remove('grant');
      if (!valid(settings)) return { status: 'Disarmed. Check the tenant, client ID and test account.' };
      await store.set({ grant: { settings, id: crypto.randomUUID(), until: now + 180000 } });
      return { status: 'Armed once. Start the test now.' };
    }
    if (request.action === 'status')
      return {
        status: grant?.used
          ? 'Selection authorized once. Check the native result.'
          : grant?.until > now
            ? 'Armed for ' + Math.ceil((grant.until - now) / 1000) + ' more seconds.'
            : 'Disarmed.',
        settings: grant?.settings,
      };
    return null;
  }
  if (!grant || grant.used || !(grant.until > now) || !authorized(sender, grant.settings)) return null;
  if (request.action === 'check')
    return { id: grant.id, account: grant.settings.account, until: grant.until };
  if (request.action !== 'consume' || request.id !== grant.id) return null;
  // Consume before replying, including when the document changes before the click.
  await store.set({ grant: { ...grant, used: true } });
  return { once: true };
}

// Serialize read/consume pairs from concurrent matching tabs.
let pending = Promise.resolve();
api.runtime.onMessage.addListener((request, sender, reply) => {
  pending = pending.then(() => handle(request, sender)).catch(() => null);
  pending.then(reply).catch(() => {});
  return true;
});
