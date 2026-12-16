import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { requireValid as check } from '../api/http.mjs';
import { localAccount, initial } from '../api/local-account.mjs';
import { readTeam, authenticateMember } from '../api/access.mjs';

const derive = promisify(scrypt);
const hash = (password, salt) =>
  derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const random = () => randomBytes(32).toString('hex');
const invalid = 'Incorrect username or password.';
export const roles = ['viewer', 'tester', 'manager'];
export const validName = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$/.test(value) &&
  value.toLowerCase() !== initial.username;
export const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export function cookie(req, name) {
  return (req.headers.cookie || '')
    .split(/;\s*/)
    .find((v) => v.startsWith(name + '='))
    ?.slice(name.length + 1);
}
export async function passwordRecord(name, password) {
  check(
    typeof password === 'string' &&
      password.trim().length >= 15 &&
      password.length <= 512 &&
      password !== initial.password &&
      password.toLowerCase() !== name.toLowerCase(),
    'Choose a different password of 15–512 characters.',
  );
  const salt = randomBytes(16);
  return [salt, await hash(password, salt)];
}

export async function identities(db, env) {
  const team = readTeam(env.PACK_TEAM_FILE);
  const local = team ? null : await localAccount(db, 0);
  const owner = local && (await db.query('SELECT username FROM local_owner')).rows[0]?.username;
  check(team || owner, 'Claim the local owner with Start QA Buddy before enabling central mode.');
  const reserved = team?.map((person) => person.name) || [owner];
  check(
    !(await db.query('SELECT 1 FROM hub_users WHERE name=ANY($1::text[])', [reserved])).rowCount,
    'A managed user name conflicts with an installation administrator or team file entry. Use separate names.',
  );
  const sessions = new Map(),
    failures = new Map();
  let pending = 0;
  const secret = random();
  const fingerprint = (value) => createHmac('sha256', secret).update(value).digest('hex');
  const user = async (name) => (await db.query('SELECT * FROM hub_users WHERE name=$1', [name])).rows[0];
  async function identity(name) {
    if (name === owner) return { name, admin: true };
    const member = team?.find((person) => person.name === name);
    if (member) return { name, admin: member.role === 'manager', legacy: member.role };
    const person = await user(name);
    if (!person?.enabled) return null;
    return {
      name,
      admin: false,
      passwordAccount: !!person.digest,
      changeRequired: person.must_change,
      version: person.version,
    };
  }
  function revoke(name) {
    for (const [id, session] of sessions) if (session.name === name) sessions.delete(id);
  }
  function issue(res, person) {
    const token = random();
    for (const [id, record] of sessions) if (record.until < Date.now()) sessions.delete(id);
    if (sessions.size >= 3000) sessions.delete(sessions.keys().next().value);
    sessions.set(fingerprint(token), {
      name: person.name,
      version: person.version,
      until: Date.now() + (person.changeRequired ? 600000 : 28800000),
    });
    res.setHeader('set-cookie', '__Host-qa=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict');
  }
  async function current(req) {
    const key = fingerprint(cookie(req, '__Host-qa') || '');
    const session = sessions.get(key);
    if (!session || session.until <= Date.now()) {
      sessions.delete(key);
      return null;
    }
    const person = await identity(session.name);
    if (!person || person.version !== session.version) {
      sessions.delete(key);
      return null;
    }
    return person;
  }
  async function login(req, res, { username: name, password }) {
    check(
      typeof name === 'string' && name.length <= 80 && typeof password === 'string' && password.length <= 512,
      invalid,
      401,
    );
    const key = fingerprint(req.socket.remoteAddress + '|' + name);
    const penalty = failures.get(key);
    check(pending < 4 && (!penalty || penalty.until < Date.now()), 'Please wait before trying again.', 429);
    pending++;
    try {
      const person = await identity(name);
      if (reserved.includes(name)) {
        const authorization = 'Basic ' + Buffer.from(name + ':' + password).toString('base64');
        const verified = team
          ? authenticateMember(team, authorization)
          : await local.authenticate({ headers: { authorization } });
        check(verified.name === name, invalid, 401);
      } else {
        const record = await user(name);
        const candidate = await hash(password, record?.salt || Buffer.alloc(16));
        check(
          person &&
            record?.enabled &&
            record.version === person.version &&
            record.digest &&
            timingSafeEqual(candidate, record.digest),
          invalid,
          401,
        );
      }
      issue(res, person);
      failures.delete(key);
      return person;
    } catch (error) {
      if (error.status !== 401) throw error;
      const count = (penalty?.count || 0) + 1;
      if (failures.size >= 5000) failures.delete(failures.keys().next().value);
      failures.set(key, {
        count,
        until: Date.now() + (count < 5 ? 0 : Math.min(60000, 1000 * 2 ** Math.min(count - 5, 6))),
      });
      check(false, invalid, 401);
    } finally {
      pending--;
    }
  }
  async function replace(person, res, input) {
    const record = await user(person.name);
    check(
      record?.digest && record.version === person.version,
      'Use the identity provider or local owner settings.',
      403,
    );
    if (!person.changeRequired) {
      check(
        typeof input.currentPassword === 'string' &&
          input.currentPassword.length <= 512 &&
          timingSafeEqual(await hash(input.currentPassword, record.salt), record.digest),
        invalid,
        401,
      );
    }
    const [salt, digest] = await passwordRecord(person.name, input.password);
    check(
      !timingSafeEqual(await hash(input.password, record.salt), record.digest),
      'Choose a different password.',
    );
    const result = await db.query(
      'UPDATE hub_users SET salt=$2,digest=$3,must_change=false,version=version+1 WHERE name=$1 AND version=$4 AND enabled RETURNING version',
      [person.name, salt, digest, person.version],
    );
    check(result.rowCount === 1, 'Account changed. Sign in again.', 409);
    revoke(person.name);
    issue(res, { name: person.name, version: result.rows[0].version });
  }
  function logout(req, res) {
    sessions.delete(fingerprint(cookie(req, '__Host-qa') || ''));
    res.setHeader('set-cookie', '__Host-qa=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict');
  }
  return { identity, login, issue, current, logout, revoke, replace, reserved };
}
