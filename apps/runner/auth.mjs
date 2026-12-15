import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const secretPattern = /^PACK_AUTH_[A-Z0-9_]+$/;
export class AuthenticationRequired extends Error {
  constructor(message = 'Authentication is required before this campaign can run.') {
    super(message);
    this.name = 'AuthenticationRequired';
    this.authRequired = true;
  }
}
const fail = (message) => {
  throw new AuthenticationRequired(message);
};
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
    return saved.state;
  } catch {
    fail('No usable saved session exists. Complete sign-in again.');
  }
}
export async function forgetProfile(app, id) {
  const profile = selected(app, id);
  if (!profile) return;
  if (profile.method !== 'interactive') fail('Only interactive sessions can be forgotten.');
  await rm(file(app, profile), { force: true });
}
export async function prepareAuthentication(app, profileId, interactive = false) {
  const target = new URL(app.path),
    profile = selected(app, profileId);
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
  if (profile.method === 'interactive' && !interactive)
    context.storageState = await load(app, profile, target.origin);
  async function verify(page) {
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
      .catch(() => fail('The signed-in identity could not be verified.'));
  }
  return {
    app,
    profile,
    target,
    context,
    authorization,
    origins: interactive ? origins(target, profile) : new Set([target.origin]),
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
  await auth.verify(page);
}
export async function captureInteractive(page, auth) {
  if (!auth.profile) return;
  key();
  try {
    const until = Date.now() + 180000;
    await page.waitForURL((url) => url.origin === auth.target.origin, { timeout: 180000 });
    await page
      .getByText(auth.profile.verifyText, { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: Math.max(1, until - Date.now()) });
    await auth.verify(page);
    await save(
      auth.app,
      auth.profile,
      auth.target.origin,
      await page.context().storageState({ indexedDB: true }),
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
