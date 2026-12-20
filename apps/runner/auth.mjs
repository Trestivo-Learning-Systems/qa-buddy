import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const secretPattern = /^PACK_AUTH_[A-Z0-9_]+$/;
// Only these locally defined categories can cross the protected session
// boundary. Never show raw provider text, identity labels or window titles.
const identityFailures = new Map([
  ['missing', 'The identity label is missing.'],
  ['ambiguous', 'The identity label is ambiguous or conflicting.'],
  ['expired', 'The current window shows an expired session.'],
  ['ownerMissing', 'The verified owner no longer shows the identity label.'],
  ['ownerAmbiguous', 'An owner has ambiguous or conflicting identity evidence.'],
  ['ownerExpired', 'An owner shows an expired session.'],
  ['ownerSet', 'The owned window set is ambiguous.'],
  ['ownerThread', 'An owner is on a different UI thread.'],
  ['ownerProcess', 'The owner process could not be confirmed.'],
  // Keep the earlier combined reason codes for older paired runners.
  ['ownerLink', 'The window is not linked to the verified owner.'],
  ['ownerAbsent', 'Windows reported no owner. The form needs its own identity label or an explicit owner.'],
  ['ownerDifferent', 'Windows reported a different owner. Check the form’s owner or expose its own identity label.'],
  ['rootHidden', 'The original owner is hidden. Keep the verified window visible.'],
  ['rootMinimized', 'The original owner is minimized. Restore it before inspection.'],
  ['intermediateOwnerAbsent', 'The intermediate form has no Windows owner. Check its link to the original window.'],
  ['intermediateOwnerDifferent', 'The intermediate form belongs to a different window. Check its link to the original window.'],
  ['intermediateHidden', 'The intermediate owner is hidden. Check which form opens the dialog.'],
  ['intermediateMinimized', 'The intermediate owner is minimized. Restore it before inspection.'],
  ['ownerState', 'The owner enabled state differs from the expected window relationship.'],
  ['ownerHidden', 'An owner is hidden or minimized.'],
  ['ownerChanged', 'The original owner or intermediate window changed.'],
]);
export const windowsIdentityMessage = (reason) => identityFailures.get(reason);

const destinationMessages = new Map([
  ['observed', 'The expected destination was observed, but the action is unverified.'],
  ['notObserved', 'The expected destination was not observed during the checks.'],
  ['unknown', 'The destination could not be assessed safely.'],
]);
export const windowsDestinationMessage = (status) => destinationMessages.get(status);

const shortcutReasons = new Map([
  ['preflight', 'Shortcut checks failed before dispatch'],
  ['verified', 'Native destination scans matched'], ['dispatch', 'Key delivery uncertain'],
  ['windows', 'Window set or foreground changed'], ['ownership', 'Window ownership unverified'],
  ['focus', 'Destination focus check failed'], ['scan', 'Destination scan failed'],
  ['menu', 'Inline menu visible'],
  ['ambiguous', 'Multiple destination matches'], ['unsupported', 'Unsafe destination control'],
  ['unstable', 'Destination changed or did not settle'], ['incomplete', 'Incomplete destination evidence'],
  ['missing', 'Destination not observed'],
]);

export function shortcutEvidence(value) {
  if (!value) return;
  const { reason, scans, scanMs, foreground, focus } = value;
  if (shortcutReasons.has(reason) && Number.isSafeInteger(scans) && scans >= 0 && scans <= 150 &&
      Number.isSafeInteger(scanMs) && scanMs >= 0 && scanMs <= 30000 &&
      ['source', 'sameProcess', 'foreign', 'unknown'].includes(foreground) &&
      ['unchanged', 'changed', 'menu', 'unknown'].includes(focus))
    return { reason, scans, scanMs, foreground, focus };
}

// Scan counts alone cannot distinguish a destination from an inline menu.
export function confirmedShortcut(result) {
  if (result?.matched !== true || result.pending === true || !Number.isSafeInteger(result.scans) ||
      result.scans < 2 || result.scans > 150) return false;
  const evidence = shortcutEvidence(result.shortcutEvidence);
  return evidence?.reason === 'verified' && evidence.scans === result.scans &&
    (result.scanMs == null || evidence.scanMs === result.scanMs) &&
    (evidence.foreground === 'source' ? ['changed', 'unchanged'].includes(evidence.focus)
      : evidence.foreground === 'sameProcess' && evidence.focus === 'changed') &&
    typeof result.windowToken === 'string' && /^\d+$/.test(result.windowToken);
}

export function shortcutMessage(value) {
  const evidence = shortcutEvidence(value);
  if (!evidence) return 'Shortcut evidence unavailable.';
  const { reason, scans, scanMs, focus, foreground } = evidence;
  const owner = { source: 'original window', sameProcess: 'another window in the same process',
    foreign: 'another process', unknown: 'unknown' }[foreground];
  const transition = focus === 'menu' ? 'A menu is active' : 'Focus ' + focus;
  return shortcutReasons.get(reason) + '. ' + scans + (scans === 1 ? ' scan in ' : ' scans in ') + scanMs +
    ' ms. Foreground window is ' + owner + '. ' + transition + '.';
}

export class AuthenticationRequired extends Error {
  constructor(message = 'Authentication is required before this campaign can run.', challenge) {
    super(message);
    this.name = 'AuthenticationRequired';
    this.authRequired = true;
    if (challenge) this.challenge = challenge;
  }
}
const fail = (message) => {
  throw new AuthenticationRequired(message);
};
export function challengeKind(page) {
  return page
    .evaluate(() => {
      const visible = (element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && box.width > 0 && box.height > 0;
      };
      // Classify inside the page. Only the category leaves this context.
      const text = (document.body?.innerText || '').toLowerCase().replace(/\s+/g, ' ');
      const otp = [...document.querySelectorAll('input')].some(
        (input) =>
          visible(input) &&
          (input.autocomplete === 'one-time-code' ||
            /(?:\botp\b|otpcode|one.?time.?code|verification.?code|authenticator.?code|2fa.?code|mfa.?code)/i.test(
              [input.name, input.id, input.getAttribute('aria-label'), input.placeholder]
                .filter(Boolean)
                .join(' '),
            )),
      );
      if (otp) return 'code';
      if (
        /(?:touch|insert|tap|use your|present your|verify with your) (?:a |your |the )?(?:usb |hardware )?(?:security key|passkey|hardware key|usb key)/.test(
          text,
        )
      )
        return 'key';
      if (
        /approve (?:the |this |your )?(?:sign.?in|login|request on your)|(?:sent|check|approve).{0,40}push notification|open.{0,30}authenticator.{0,30}approve|check.{0,20}(phone|authenticator).{0,40}(approve|prompt)/.test(
          text,
        )
      )
        return 'push';
      if (
        /(?:enter|type|provide|submit|sent).{0,36}(?:verification|one.time|authenticator|sign.in|authentication|six.digit|6.digit|security) code|enter (?:the )?code (?:from|sent|we)/.test(
          text,
        )
      )
        return 'code';
      return null;
    })
    .catch(() => null);
}
function challengeError(profile, kind) {
  return new AuthenticationRequired(
    'A second-factor challenge requires a person on the runner. No code was read or submitted.',
    kind || profile.challenge || 'unknown',
  );
}
function secret(name) {
  if (typeof name !== 'string' || !secretPattern.test(name) || !process.env[name])
    fail('A required authentication secret is unavailable.');
  return process.env[name];
}
function key() {
  const value = process.env.PACK_AUTH_STATE_KEY;
  const bytes =
    value && (/^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64'));
  if (!bytes || bytes.length !== 32) fail('Set PACK_AUTH_STATE_KEY to a 32-byte base64 or hex value.');
  return bytes;
}
function file(app, profile) {
  return resolve('data/auth-state', `${app.id}~${profile.id}.json.enc`);
}
function selected(app, profileId) {
  if (!profileId) return null;
  const profile = app.profiles?.find((item) => item.id === profileId);
  if (!profile || !idPattern.test(profile.id || ''))
    fail('The selected authentication profile is unavailable.');
  if (typeof profile.verifyText !== 'string' || !profile.verifyText.trim())
    fail('The authentication profile requires a signed-in marker.');
  return profile;
}
function origins(target, profile) {
  const list = new Set([target.origin]);
  for (const value of profile.allowedLoginOrigins || []) {
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol)) throw Error();
      list.add(url.origin);
    } catch {
      fail('The authentication profile has an invalid login origin.');
    }
  }
  return list;
}
function sessionStorageAllowed(origin) {
  const configured = process.env.PACK_AUTH_SESSION_ORIGINS;
  if (!configured) return false;
  return configured.split(',').some((value) => {
    try {
      const url = new URL(value.trim());
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      return (
        url.origin === origin &&
        url.pathname === '/' &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
      );
    } catch {
      return false;
    }
  });
}
function sessionEntries(value) {
  if (!Array.isArray(value) || value.length > 100) return [];
  let size = 0;
  const entries = [];
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2 || !entry.every((part) => typeof part === 'string'))
      return [];
    size += Buffer.byteLength(entry[0]) + Buffer.byteLength(entry[1]);
    if (size > 64 * 1024) return [];
    entries.push(entry);
  }
  return entries;
}
async function captureSessionStorage(page, origin) {
  if (!sessionStorageAllowed(origin) || new URL(page.url()).origin !== origin) return [];
  return sessionEntries(
    await page.evaluate(() =>
      Array.from({ length: window.sessionStorage.length }, (_, index) => {
        const key = window.sessionStorage.key(index);
        return key === null ? null : [key, window.sessionStorage.getItem(key) || ''];
      }).filter(Boolean),
    ),
  );
}
async function save(app, profile, origin, state) {
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), nonce);
  const host = new URL(origin).hostname;
  const scoped = {
    cookies: (state.cookies || []).filter(
      (cookie) =>
        host === cookie.domain.replace(/^\./, '') ||
        (cookie.domain.startsWith('.') && host.endsWith(cookie.domain)),
    ),
    origins: (state.origins || []).filter((entry) => entry.origin === origin),
  };
  const storedSession = sessionStorageAllowed(origin) ? sessionEntries(state.sessionStorage) : [];
  if (storedSession.length) scoped.sessionStorage = storedSession;
  const data = Buffer.concat([
    cipher.update(JSON.stringify({ app: app.id, profile: profile.id, origin, state: scoped })),
    cipher.final(),
  ]);
  await mkdir(resolve('data/auth-state'), { recursive: true, mode: 0o700 });
  await writeFile(
    file(app, profile),
    JSON.stringify({
      v: 1,
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    }),
    { mode: 0o600 },
  );
}
async function load(app, profile, origin) {
  try {
    const input = JSON.parse(await readFile(file(app, profile), 'utf8'));
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(input.nonce, 'base64'));
    decipher.setAuthTag(Buffer.from(input.tag, 'base64'));
    const saved = JSON.parse(
      Buffer.concat([decipher.update(Buffer.from(input.data, 'base64')), decipher.final()]).toString(),
    );
    if (
      input.v !== 1 ||
      saved.app !== app.id ||
      saved.profile !== profile.id ||
      saved.origin !== origin ||
      !saved.state
    )
      throw Error();
    return {
      storageState: { cookies: saved.state.cookies || [], origins: saved.state.origins || [] },
      sessionStorage: sessionStorageAllowed(origin) ? sessionEntries(saved.state.sessionStorage) : [],
    };
  } catch {
    fail('No usable saved session exists. Complete sign-in again.');
  }
}
export async function forgetProfile(app, id, forceMfa = false) {
  const profile = selected(app, id);
  if (!profile) return;
  if (profile.method !== 'interactive' && !profile.mfa && !(profile.method === 'password' && forceMfa))
    fail('Only interactive or second-factor sessions can be forgotten.');
  await rm(file(app, profile), { force: true });
}
export async function restoreSessionStorage(page, auth) {
  const entries = sessionEntries(auth?.sessionStorage);
  if (!entries.length || !sessionStorageAllowed(auth.target.origin)) return null;
  // The caller disposes this page-level script immediately after the initial
  // navigation. Saved sessionStorage is never replayed on a reload or sign-out.
  return page.addInitScript(
    ({ origin, values }) => {
      if (window.top !== window || window.location.origin !== origin) return;
      for (const [name, value] of values) window.sessionStorage.setItem(name, value);
    },
    { origin: auth.target.origin, values: entries },
  );
}
export async function prepareAuthentication(app, profileId, interactive = false, forceMfa = false) {
  const target = new URL(app.path),
    selectedProfile = selected(app, profileId),
    profile = selectedProfile && { ...selectedProfile, mfa: selectedProfile.mfa || forceMfa };
  if (!profile)
    return { profile: null, target, context: {}, origins: new Set([target.origin]), verify: async () => {} };
  const context = {};
  const authorization = profile.method === 'bearer' ? 'Bearer ' + secret(profile.tokenEnv) : undefined;
  if (profile.method === 'certificate')
    context.clientCertificates = [
      {
        origin: target.origin,
        cert: Buffer.from(secret(profile.certEnv), 'base64'),
        key: Buffer.from(secret(profile.keyEnv), 'base64'),
        passphrase: profile.passphraseEnv ? secret(profile.passphraseEnv) : undefined,
      },
    ];
  let sessionStorage = [];
  if ((profile.method === 'interactive' || (profile.method === 'password' && profile.mfa)) && !interactive) {
    const saved = await load(app, profile, target.origin);
    context.storageState = saved.storageState;
    sessionStorage = saved.sessionStorage;
  }
  async function verify(page) {
    const challenge = await challengeKind(page);
    if (challenge) throw challengeError(profile, challenge);
    if (new URL(page.url()).origin !== target.origin)
      fail('The application session is no longer authenticated.');
    if (
      profile.expiredText &&
      (await page.getByText(profile.expiredText, { exact: false }).filter({ visible: true }).count())
    )
      fail('The application session is no longer authenticated.');
    await page
      .getByText(profile.verifyText, { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: 5000 })
      .catch(async () => {
        const delayed = await challengeKind(page);
        if (delayed) throw challengeError(profile, delayed);
        fail('The signed-in identity could not be verified.');
      });
  }
  return {
    app,
    profile,
    target,
    context,
    authorization,
    origins: interactive ? origins(target, profile) : new Set([target.origin]),
    sessionStorage,
    verify,
  };
}
export async function signIn(page, auth) {
  const profile = auth.profile;
  if (!profile) return;
  if (profile.method === 'password') {
    try {
      if (new URL(page.url()).origin !== auth.target.origin)
        fail('The password sign-in page is outside the approved application origin.');
      const initialChallenge = await challengeKind(page);
      if (initialChallenge) throw challengeError(profile, initialChallenge);
      await page.getByLabel(profile.usernameLabel, { exact: true }).fill(secret(profile.usernameEnv));
      await page.getByLabel(profile.passwordLabel, { exact: true }).fill(secret(profile.passwordEnv));
      if (profile.submitLabel)
        await page.getByRole('button', { name: profile.submitLabel, exact: true }).click();
      await page.waitForLoadState('domcontentloaded');
    } catch (error) {
      if (error instanceof AuthenticationRequired) throw error;
      fail('Form sign-in could not be completed.');
    }
  }
  const challenge = await challengeKind(page);
  if (challenge || auth.profile.mfa) throw challengeError(auth.profile, challenge);
  await auth.verify(page);
}
export async function captureInteractive(page, auth, onChallenge) {
  if (!auth.profile) return;
  key();
  try {
    const until = Date.now() + 180000;
    let reported;
    while (Date.now() < until) {
      if (page.isClosed()) throw Error('Window closed');
      const detected =
        (await challengeKind(page)) ||
        (!reported && auth.profile.mfa ? auth.profile.challenge || 'unknown' : null);
      if (detected && detected !== reported) {
        reported = detected;
        onChallenge?.(detected);
      }
      const onTarget = new URL(page.url()).origin === auth.target.origin;
      const marker =
        onTarget &&
        (await page.getByText(auth.profile.verifyText, { exact: true }).filter({ visible: true }).count());
      if (marker) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (Date.now() >= until) throw Error('Timed out');
    await auth.verify(page);
    await save(
      auth.app,
      auth.profile,
      auth.target.origin,
      {
        ...(await page.context().storageState({ indexedDB: true })),
        sessionStorage: await captureSessionStorage(page, auth.target.origin),
      },
    );
  } catch (error) {
    if (error instanceof AuthenticationRequired) throw error;
    fail('Interactive sign-in was not completed.');
  }
}
export async function verifyNativeAuthentication(snapshot, app, profileId) {
  const profile = selected(app, profileId);
  if (!profile) return;
  const text = String(snapshot?.text || '');
  if (profile.expiredText && text.includes(profile.expiredText))
    fail('The application session is no longer authenticated.');
  if (profile.verifyText && !text.includes(profile.verifyText))
    fail('The signed-in identity could not be verified.');
}
export async function verifyElectronAuthentication(page, app, profileId) {
  const profile = selected(app, profileId);
  if (!profile) return;
  if (
    profile.expiredText &&
    (await page.getByText(profile.expiredText, { exact: false }).filter({ visible: true }).count())
  )
    fail('The application session is no longer authenticated.');
  await page
    .getByText(profile.verifyText, { exact: true })
    .first()
    .waitFor({ state: 'visible', timeout: 5000 })
    .catch(() => fail('The signed-in identity could not be verified.'));
}
