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

// Only fixed, local status codes are retained. Never record page text, the
// sender URL, the authority, account, client, tab ID or query parameters.
const messages = {
  started: 'Picker script started.',
  authority: 'Request rejected. Check the authority host and tenant path.',
  context: 'Request rejected. Use a normal top-level browser tab.',
  duplicate: 'Request rejected. Duplicate or invalid parameters.',
  client: 'Request rejected. Check the application ID.',
  hint: 'Request rejected. Login hint differs.',
  flow: 'Request rejected. Expected authorization code with S256 PKCE.',
  callback: 'Request rejected. Expected a local desktop callback.',
  prompt: 'Request rejected. Interactive prompt requires manual sign-in.',
  approved: 'Request accepted. Waiting for an account picker.',
  inactive: 'Browser rejected focus. The sign-in tab is inactive.',
  focus: 'Sign-in page lost focus or is hidden.',
  markup: 'Account picker layout not recognized. No visible buttons.',
  container: 'Matching label found outside a recognized picker container.',
  nested: 'Account text in a link or nested controls. Select manually.',
  labels: 'Visible buttons found, but no unique account label matched.',
  missing: 'Picker container recognized. No matching account label is visible.',
  ready: 'Picker container and one account label matched.',
  blocked: 'Account button is obscured or unavailable.',
  ambiguous: 'Multiple matching buttons. Select manually.',
  challenge: 'Challenge or editable field detected. Continue manually.',
  changed: 'Sign-in page changed. Check the browser.',
  timeout: 'Picker wait timed out. Continue manually.',
  consumed: 'Approval consumed. Checking the button again.',
  clicked: 'One selection sent. Verify the native result.',
  cancelled: 'Selection cancelled after the page or focus changed.',
  failed: 'Picker script stopped. Continue manually.',
};

async function note(grant, code) {
  const events = grant.events || [];
  if (events.at(-1) === code) return;
  grant.events = [...events, code].slice(-12);
  await store.set({ grant });
}

function rejection(sender, settings) {
  if (sender.frameId !== 0 || sender.tab?.incognito !== false) return 'context';
  const url = new URL(sender.url);
  const approved = authority(settings.tenant);
  if (
    !approved ||
    url.username ||
    url.password ||
    url.hash ||
    url.origin + url.pathname.toLowerCase() !== approved + '/oauth2/v2.0/authorize'
  )
    return 'authority';
  const get = (key) => {
    const entries = url.searchParams.getAll(key);
    if (entries.length > 1) throw Error();
    return entries[0] || '';
  };
  const hint = get('login_hint');
  const redirect = get('redirect_uri');
  if (
    !/^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}\/?$/i.test(redirect) ||
    !(Number(new URL(redirect).port) >= 1024)
  )
    return 'callback';
  if (
    get('response_type') !== 'code' ||
    get('code_challenge_method') !== 'S256' ||
    !/^[\w-]{43}$/.test(get('code_challenge'))
  )
    return 'flow';
  if (normalize(get('client_id')) !== settings.client) return 'client';
  if (hint && normalize(hint) !== settings.account) return 'hint';
  if (!['', 'select_account'].includes(get('prompt'))) return 'prompt';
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
        events: (grant?.events || []).map((code) => messages[code]),
      };
    return null;
  }
  if (!grant) return null;
  if (request.action === 'note' && request.id === grant.id) {
    const allowed = grant.used
      ? ['clicked', 'cancelled', 'failed']
      : [
          'focus',
          'markup',
          'container',
          'nested',
          'labels',
          'missing',
          'ready',
          'blocked',
          'ambiguous',
          'challenge',
          'changed',
          'timeout',
          'failed',
        ];
    if (allowed.includes(request.code)) await note(grant, request.code);
    return null;
  }
  if (grant.used || !(grant.until > now)) return null;
  if (request.action === 'check') await note(grant, 'started');
  let reason;
  try {
    reason = rejection(sender, grant.settings);
  } catch {
    reason = 'duplicate';
  }
  if (reason) {
    await note(grant, reason);
    return null;
  }
  if (!sender.tab?.active) {
    await note(grant, 'inactive');
    return request.action === 'check' || (request.action === 'consume' && request.id === grant.id)
      ? { waiting: true, id: grant.id, until: grant.until }
      : null;
  }
  if (request.action === 'check') {
    await note(grant, 'approved');
    return { id: grant.id, account: grant.settings.account, until: grant.until };
  }
  if (request.action !== 'consume' || request.id !== grant.id) return null;
  // Consume before replying, even if the page changes before the click.
  grant.used = true;
  await note(grant, 'consumed');
  return { once: true };
}

// Serialize read/consume pairs from concurrent matching tabs.
let pending = Promise.resolve();
api.runtime.onMessage.addListener((request, sender, reply) => {
  pending = pending.then(() => handle(request, sender)).catch(() => null);
  pending.then(reply).catch(() => {});
  return true;
});
