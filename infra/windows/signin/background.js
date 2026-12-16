// No native port, cookies, tab enumeration or credential API. Only the browser
// supplies the sender URL. Never persist it, forward it or put it in diagnostics.
const api = globalThis.browser || chrome;
const store = api.storage.session;
const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const normalize = (s) =>
  String(s || '')
    .trim()
    .toLowerCase();
// The manifest can only scope CIAM by suffix. Bind the approval to one
// exact HTTPS authority and tenant path for both check and consume.
function authority(value) {
  if (!value || value.length > 180) return;
  const ciam =
    /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.ciamlogin\.com(?::443)?(?:\/([a-z0-9.-]+))?\/?$/.exec(
      value,
    );
  if (ciam) {
    const [, name, path] = ciam;
    const domain = name + '.onmicrosoft.com';
    const tenant = path || (guid.test(name) ? name : domain);
    if (tenant !== domain && tenant !== name && !guid.test(tenant)) return;
    if (guid.test(name) && tenant !== name) return;
    return 'https://' + name + '.ciamlogin.com/' + tenant;
  }
  // A missing or malformed CIAM subdomain must never become a workforce tenant.
  if (value.includes('ciamlogin.com')) return;
  if (guid.test(value) || /^(?:organizations|common|consumers|[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.test(value))
    return 'https://login.microsoftonline.com/' + value;
}

function validAccount({ client, account }) {
  return guid.test(client) && account.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account);
}

function authorized(sender, settings) {
  if (sender.frameId !== 0 || !sender.tab?.active || sender.tab.incognito) return false;
  const url = new URL(sender.url);
  const approved = authority(settings.tenant);
  if (
    !approved ||
    url.username ||
    url.password ||
    url.hash ||
    url.origin + url.pathname.toLowerCase() !== approved + '/oauth2/v2.0/authorize'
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
      const approved = authority(settings.tenant);
      if (!approved)
        return {
          status:
            'Disarmed. Enter a tenant or a CIAM authority such as https://contoso.ciamlogin.com/ with an optional tenant ID. Omit query parameters.',
        };
      if (!validAccount(settings)) return { status: 'Disarmed. Check the client ID and test account.' };
      await store.set({ grant: { settings, id: crypto.randomUUID(), until: now + 180000 } });
      return { status: 'Armed once for ' + approved + '. Start the test now.' };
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
