// One installation owner for single-user deployments. Team deployments use access.mjs instead.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { verifyOwnerCode } from './owner-recovery.mjs';
import { requireValid } from './http.mjs';

const derive = promisify(scrypt);
export const initial = { username: 'admin', password: 'QA-Buddy-Setup!' };
const lifetime = 8 * 60 * 60 * 1000;
const setupLifetime = 10 * 60 * 1000;
const hash = (value, salt) => derive(value, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const invalid = 'Incorrect username or password.';

function validatePassword(username, password) {
  requireValid(
    typeof password === 'string' &&
      password.trim().length >= 15 &&
      password.length <= 512 &&
      password !== initial.password &&
      password.toLowerCase() !== username.toLowerCase(),
    'Choose a new password of 15–512 characters, different from your username and the starter password.',
  );
}

function validateCredentials(username, password) {
  requireValid(
    typeof username === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(username) &&
      username.toLowerCase() !== initial.username,
    'Choose a new username with 3–64 letters, numbers, dots, underscores or hyphens.',
  );
  validatePassword(username, password);
}

// Deliberately outside the backup table list. Restoring someone else's library must never
// change who can manage this installation, nor enable the starter credentials again.
export async function localAccount(db, port, now = Date.now) {
  await db.query(`CREATE TABLE IF NOT EXISTS local_owner (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    username text NOT NULL, salt bytea NOT NULL, digest bytea NOT NULL
  );
  ALTER TABLE local_owner ADD COLUMN IF NOT EXISTS recovery_hash bytea,
    ADD COLUMN IF NOT EXISTS recovery_until timestamptz`);
  let owner = (await db.query('SELECT username,salt,digest FROM local_owner')).rows[0];
  const cookieName = 'qa_owner_' + port;
  const sessions = new Map();
  let failures = 0,
    retryAt = 0,
    busy = false,
    updating = false;

  function current(req) {
    const token = (req.headers.cookie || '')
      .split(/;\s*/)
      .find((v) => v.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1);
    const session = sessions.get(token);
    if (session && session.until > now() && session.setup === !owner) return { ...session, token };
    sessions.delete(token);
    return null;
  }
  function issue(req, res, setup) {
    sessions.delete(current(req)?.token);
    for (const [id, session] of sessions) if (session.until <= now()) sessions.delete(id);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { setup, until: now() + (setup ? setupLifetime : lifetime) });
    res.setHeader('Set-Cookie', cookieName + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict');
  }
  const member = () => ({ role: 'manager', name: owner.username });
  async function check(username, password) {
    requireValid(now() >= retryAt && !busy, 'Please wait a moment before signing in again.', 429);
    busy = true;
    const before = owner;
    try {
      const valid =
        typeof username === 'string' &&
        typeof password === 'string' &&
        password.length <= 512 &&
        (owner
          ? timingSafeEqual(await hash(password, owner.salt), owner.digest) && username === owner.username
          : username === initial.username && password === initial.password);
      requireValid(owner === before, 'The sign-in changed. Sign in again.', 401);
      if (!valid) {
        if (++failures >= 5) retryAt = now() + Math.min(60000, 1000 * 2 ** Math.min(6, failures - 5));
        requireValid(false, invalid, 401);
      }
      failures = 0;
    } finally {
      busy = false;
    }
  }
  async function authenticate(req) {
    requireValid(owner, 'Complete first-run setup before using QA Buddy.', 401);
    if (current(req)) return member();
    // Preserve CLI and reporter Basic authentication, but never allow the starter login here.
    const header = req.headers.authorization;
    requireValid(header?.startsWith('Basic '), 'Sign in to QA Buddy.', 401);
    const credentials = Buffer.from(header.slice(6), 'base64').toString();
    const split = credentials.indexOf(':');
    requireValid(split > 0, invalid, 401);
    await check(credentials.slice(0, split), credentials.slice(split + 1));
    return member();
  }
  async function handle(req, res, path, input) {
    const session = current(req);
    if (path === '/api/account') {
      requireValid(req.method === 'GET', 'Use GET.', 405);
      return {
        mode: 'local',
        firstRun: !owner,
        changeRequired: !!session?.setup,
        signedIn: !!session && !!owner,
      };
    }
    requireValid(req.method === 'POST', 'Use POST.', 405);
    if (path === '/api/account/logout') {
      sessions.delete(session?.token);
      res.setHeader('Set-Cookie', cookieName + '=; Max-Age=0; Path=/api; HttpOnly; SameSite=Strict');
      return { signedIn: false };
    }
    if (path === '/api/account/login') {
      await check(input.username, input.password);
      issue(req, res, !owner);
      return { changeRequired: !owner, signedIn: !!owner };
    }
    if (path === '/api/account/change' || path === '/api/account/recover') {
      requireValid(owner, 'Complete setup before changing the local sign-in.', 403);
      requireValid(!updating, 'Please wait a moment before trying again.', 429);
      updating = true;
      try {
        const recovery = path === '/api/account/recover';
        const username = recovery ? owner.username : input.username;
        const { password } = input;
        const reuse = 'Choose a password different from your current password.';
        let redeem;
        if (recovery) {
          redeem = await verifyOwnerCode(db, input.code);
          validatePassword(username, password);
          requireValid(!timingSafeEqual(await hash(password, owner.salt), owner.digest), reuse);
        } else {
          // A staged update, a browser cookie or the starter login alone never grants a reset.
          await check(input.currentUsername, input.currentPassword);
          validateCredentials(username, password);
          requireValid(password !== input.currentPassword, reuse);
        }
        const salt = randomBytes(16);
        const digest = await hash(password, salt);
        if (recovery) await redeem(salt, digest);
        else {
          const result = await db.query(
            `UPDATE local_owner SET username=$1, salt=$2, digest=$3, recovery_hash=NULL, recovery_until=NULL
               WHERE singleton AND digest=$4`,
            [username, salt, digest, owner.digest],
          );
          requireValid(result.rowCount === 1, 'The sign-in changed. Sign in again.', 409);
        }
        owner = { username, salt, digest };
        sessions.clear();
        failures = retryAt = 0;
        if (!recovery) {
          issue(req, res, false);
          return { signedIn: true, changeRequired: false };
        }
        res.setHeader('Set-Cookie', cookieName + '=; Max-Age=0; Path=/api; HttpOnly; SameSite=Strict');
        return { signedIn: false };
      } finally {
        updating = false;
      }
    }
    requireValid(path === '/api/account/activate', 'Unknown account action.', 404);
    requireValid(!owner && session?.setup, 'Sign in with the starter account to complete setup.', 403);
    const { username, password } = input;
    validateCredentials(username, password);
    const salt = randomBytes(16);
    const digest = await hash(password, salt);
    requireValid(current(req)?.setup, 'Setup expired. Sign in again.', 403);
    // The constraint also handles simultaneous activations from separate browser windows.
    const result = await db.query(
      'INSERT INTO local_owner (username,salt,digest) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [username, salt, digest],
    );
    requireValid(result.rowCount === 1, 'Another session already completed setup. Sign in again.', 409);
    owner = { username, salt, digest };
    sessions.clear();
    issue(req, res, false);
    return { signedIn: true, changeRequired: false };
  }
  return { authenticate, handle };
}
