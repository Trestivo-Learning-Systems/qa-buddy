import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { localAccount } from './local-account.mjs';

function store() {
  let row;
  return {
    async query(sql, args) {
      if (sql.startsWith('CREATE TABLE')) return {};
      if (sql.startsWith('SELECT')) return { rows: row ? [row] : [] };
      if (sql.startsWith('UPDATE local_owner')) {
        const [username, salt, digest, previous] = args;
        if (!row?.digest.equals(previous)) return { rowCount: 0 };
        row = { username, salt, digest };
        return { rowCount: 1 };
      }
      assert.match(sql, /INSERT INTO local_owner/);
      if (row) return { rowCount: 0 };
      const [username, salt, digest] = args;
      row = { username, salt, digest };
      return { rowCount: 1 };
    },
  };
}
const starter = { username: 'admin', password: 'QA-Buddy-Setup!' };
function session(account) {
  const req = { headers: {}, method: 'POST' };
  const res = {
    setHeader(name, value) {
      assert.equal(name, 'Set-Cookie');
      assert.match(value, /HttpOnly; SameSite=Strict/);
      req.headers.cookie = value.split(';')[0];
    },
  };
  return { req, action: (path, data) => account.handle(req, res, '/api/account/' + path, data) };
}
test('starter session can only replace credentials, expires and cannot be reused', async () => {
  let now = 0;
  const db = store(),
    account = await localAccount(db, 4174, () => now);
  const first = session(account),
    other = session(account);
  await assert.rejects(first.action('activate', {}), { status: 403 });
  await first.action('login', starter);
  await assert.rejects(account.authenticate(first.req), { status: 401 });
  now += 610000;
  await assert.rejects(first.action('activate', {}), { status: 403 });
  await first.action('login', starter);
  await other.action('login', starter);
  const user = { username: 'tester', password: randomBytes(32).toString('hex') };
  for (const bad of [
    starter,
    { ...user, password: 'short' },
    { ...user, password: starter.password },
    { ...user, username: 'ADMIN' },
  ])
    await assert.rejects(first.action('activate', bad), { status: 400 });
  await first.action('activate', user);
  await assert.rejects(account.authenticate(other.req), { status: 401 });
  await assert.rejects(other.action('activate', user), { status: 403 });
  assert.deepEqual(await account.authenticate(first.req), { name: user.username, role: 'manager' });
  const restarted = await localAccount(db, 4174, () => now);
  await assert.rejects(restarted.authenticate(first.req), { status: 401 });
  await assert.rejects(session(restarted).action('login', starter), { status: 401 });
  const basic = 'Basic ' + Buffer.from(user.username + ':' + user.password).toString('base64');
  assert.equal((await restarted.authenticate({ headers: { authorization: basic } })).name, user.username);
  now += 8 * 3600000;
  await assert.rejects(account.authenticate(first.req), { status: 401 });
});
test('repeated invalid login attempts back off', async () => {
  let now = 0;
  const client = session(await localAccount(store(), 4174, () => now));
  for (let i = 0; i < 5; i++) await assert.rejects(client.action('login', {}), { status: 401 });
  await assert.rejects(client.action('login', starter), { status: 429 });
  now += 2000;
  assert((await client.action('login', starter)).changeRequired);
});

test('upgrading a local owner requires their current credentials and revokes prior sessions', async () => {
  const db = store();
  const account = await localAccount(db, 4174);
  const client = session(account);
  const original = { username: 'tester', password: randomBytes(32).toString('hex') };
  const next = { username: 'operator', password: randomBytes(32).toString('hex') };
  const change = { currentUsername: original.username, currentPassword: original.password, ...next };
  await client.action('login', starter);
  await assert.rejects(client.action('change', change), { status: 403 });
  await client.action('activate', original);
  const other = session(account);
  await other.action('login', original);
  await assert.rejects(client.action('change', { ...change, currentPassword: starter.password }), {
    status: 401,
  });
  await assert.rejects(client.action('change', { ...change, currentUsername: 'someone' }), { status: 401 });
  for (const invalid of [
    { username: 'AdMiN' },
    { username: 'invalid name' },
    { password: 'short' },
    { password: starter.password },
    { password: original.password },
  ])
    await assert.rejects(client.action('change', { ...change, ...invalid }), { status: 400 });
  assert.equal((await account.authenticate(client.req)).name, original.username);
  const stale = await localAccount(db, 4174);
  const previousCookie = client.req.headers.cookie;
  const pending = client.action('change', change);
  await assert.rejects(other.action('change', change), { status: 429 });
  assert((await pending).signedIn);
  assert.notEqual(client.req.headers.cookie, previousCookie);
  assert.equal((await account.authenticate(client.req)).name, next.username);
  await assert.rejects(account.authenticate(other.req), { status: 401 });
  await assert.rejects(session(stale).action('change', change), { status: 409 });
  const restarted = await localAccount(db, 4174);
  const login = session(restarted);
  for (const invalid of [original, starter, { ...next, password: original.password }])
    await assert.rejects(login.action('login', invalid), { status: 401 });
  assert((await login.action('login', next)).signedIn);
});
