import { configuredAddresses, interfaces, saveAddresses } from './addresses.mjs';
import { serverSettings } from './config.mjs';
import { pipeline } from 'node:stream/promises';
import { requireValid as check } from '../api/http.mjs';
import { identities } from './identity.mjs';
import { entra } from './entra.mjs';
import { install, memberships, audit, administration, administer } from './store.mjs';
import { runnerRelay } from './relay.mjs';
import { workers } from './workers.mjs';
import { operations } from './operations.mjs';

const json = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};
function redirect(res, location) {
  res.writeHead(303, { location, 'cache-control': 'no-store' });
  res.end();
}

export async function central(env) {
  const settings = await serverSettings(env);
  const { origin } = settings;
  const { db, transaction } = await import('../api/db.mjs');
  const lock = await db.connect();
  check(
    (await lock.query('SELECT pg_try_advisory_lock(504177,hashtext(current_schema())) AS ok')).rows[0].ok,
    'Central server already running.',
  );
  lock.on('error', () => process.exit(1));
  await install(db);
  const auth = await identities(db, env);
  const sso = entra(env, origin);
  const relay = runnerRelay();
  const pinned = !!env.PACK_PARALLEL_RUNNERS;
  const savedParallel = async () =>
    (await db.query('SELECT parallel_runners FROM hub_settings WHERE singleton')).rows[0].parallel_runners;
  // Keep slot keys stable for the lifetime of every project worker, including lazy starts.
  const parallel = pinned ? env.PACK_PARALLEL_RUNNERS === '1' : await savedParallel();
  const pool = workers({ ...env, PACK_PARALLEL_RUNNERS: parallel ? '1' : '0' }, relay);
  const ops = operations(db, auth, pool);
  await pool.open({ id: 'default' });
  await db.query(
    "UPDATE hub_jobs SET status='interrupted',note='Check the journal before retrying.' WHERE status='dispatching'",
  );
  const timer = setInterval(
    () =>
      ops.tick().catch(() => console.error('Queue check failed. Check the database and project service.')),
    2000,
  );
  const stop = () => {
    clearInterval(timer);
    pool.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      stop();
      process.exit(0);
    });
  process.on('exit', stop);

  async function account(person) {
    const projects = (await memberships(db, person)).map(({ space, ...p }) => p);
    return {
      mode: 'central',
      sso: !!sso,
      signedIn: !!person && !person.changeRequired,
      changeRequired: !!person?.changeRequired,
      username: person?.name,
      admin: !!person?.admin,
      passwordAccount: !!person?.passwordAccount,
      projects,
    };
  }
  async function route(req, res, url, readBody) {
    const path = url.pathname;
    const post = req.method === 'POST';
    check(post || req.method === 'GET', 'Use GET or POST.', 405);
    if (path === '/api/runner/link' || path === '/api/runner/poll')
      return relay.handle(req, res, path, readBody);
    if (!post && path === '/api/health') return json(res, 200, { ok: true });
    if (!post && path === '/api/account/entra' && sso) return redirect(res, sso.begin(res));
    if (!post && path === '/api/account/entra/callback' && sso) {
      try {
        const oid = await sso.complete(req, url);
        const record = (
          await db.query('SELECT name FROM hub_users WHERE oid=$1 AND tenant=$2 AND enabled', [
            oid,
            sso.tenant,
          ])
        ).rows[0];
        check(record && !auth.reserved.includes(record.name), 'Ask an administrator for access.', 403);
        const person = await auth.identity(record.name);
        check(person, 'Account disabled.', 403);
        await audit(db, person.name, null, 'entra.login');
        auth.issue(res, person);
        return redirect(res, '/');
      } catch {
        return redirect(res, '/?signin=failed');
      }
    }
    let input;
    if (post) {
      check(
        req.headers.origin === origin &&
          req.headers['content-type']?.split(';')[0].trim() === 'application/json',
        'Use the HTTPS dashboard.',
        403,
      );
      const bytes = await readBody(
        req,
        path.startsWith('/api/account') || path.startsWith('/api/admin') ? 16384 : 50 * 1024 * 1024,
      );
      input = JSON.parse(bytes?.toString() || '{}');
      check(input && typeof input === 'object' && !Array.isArray(input), 'Expected a JSON object.');
    }
    if (post && path === '/api/account/login') {
      const person = await auth.login(req, res, input).catch(async (error) => {
        if (error.status === 401) await audit(db, 'anonymous', null, 'login.failed', null, 401);
        throw error;
      });
      await audit(db, person.name, null, 'login');
      return json(res, 200, await account(person));
    }
    const person = await auth.current(req);
    if (!post && path === '/api/account') return json(res, 200, await account(person));
    if (post && path === '/api/account/logout') {
      auth.logout(req, res);
      return json(res, 200, { signedIn: false });
    }
    check(person, 'Sign in to the team server.', 401);
    if (post && path === '/api/account/password') {
      await auth.replace(person, res, input);
      await audit(db, person.name, null, 'password.changed');
      return json(res, 200, { signedIn: true });
    }
    check(!person.changeRequired, 'Replace the temporary password.', 403);
    if (path === '/api/admin/parallel') {
      check(person.admin, 'Server administrator access required.', 403);
      if (post) {
        check(!pinned, 'PACK_PARALLEL_RUNNERS controls parallel execution.', 409);
        check(typeof input.enabled === 'boolean', 'Choose whether to enable parallel execution.');
        await transaction(async (tx) => {
          await tx.query('UPDATE hub_settings SET parallel_runners=$1 WHERE singleton', [input.enabled]);
          await audit(tx, person.name, null, 'parallel.saved', input.enabled);
        });
      }
      return json(res, 200, { active: parallel, selected: pinned ? parallel : await savedParallel(), pinned });
    }
    if (path === '/api/admin/network') {
      check(person.admin, 'Server administrator access required.', 403);
      if (post) {
        const saved = await saveAddresses(env, input.addresses);
        await audit(db, person.name, null, 'network.saved', saved.join(', '));
        return json(res, 200, { saved });
      }
      return json(res, 200, {
        origin,
        active: settings.hosts,
        fingerprint: settings.fingerprint,
        expires: settings.expires,
        pinned: Boolean(env.PACK_CENTRAL_BIND),
        available: interfaces(),
        selected: await configuredAddresses(env).catch(() => []),
        connected: req.socket.localAddress,
      });
    }
    if (path === '/api/admin') {
      check(person.admin, 'Server administrator access required.', 403);
      return json(
        res,
        200,
        post ? await transaction((tx) => administer(tx, person, auth, input, sso)) : await administration(db),
      );
    }
    const match = path.match(/^\/api\/p\/(default|[0-9a-f-]{36})\/(.+)$/);
    check(match, 'Select an accessible project.', 404);
    const project = await ops.access(person, match[1]);
    const action = match[2];
    check(!action.startsWith('account') && !action.includes('\\'), 'Unknown project route.', 404);
    let event,
      status = 500;
    if (post) {
      const subject =
        action === 'library' || action === 'campaigns'
          ? input.name
          : action.startsWith('pairing/')
            ? input.target || input.id
            : action.startsWith('team/')
              ? input.id || input.target
              : null;
      event = await audit(
        db,
        person.name,
        project.id,
        action.slice(0, 140),
        typeof subject === 'string' ? subject : null,
        102,
      );
    }
    try {
      if (action.startsWith('team/')) {
        const value = await ops.projectAction(project, person, action.slice(5), input);
        status = 200;
        return json(res, 200, value);
      }
      const upstream = await pool.request(project, person, '/api/' + action + url.search, input);
      status = upstream.status;
      for (const key of ['content-type', 'content-disposition', 'content-length'])
        if (upstream.headers.has(key)) res.setHeader(key, upstream.headers.get(key));
      res.writeHead(status, { 'cache-control': 'no-store' });
      if (upstream.body) await pipeline(upstream.body, res);
      else res.end();
    } catch (error) {
      status = error.status || 500;
      throw error;
    } finally {
      if (event) await db.query('UPDATE hub_audit SET status=$1 WHERE id=$2', [status, event]);
    }
  }
  async function handle(req, res, url, readBody) {
    try {
      await route(req, res, url, readBody);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error.code === '23505')
        return json(res, 409, { error: 'This name or identity is already in use.' });
      if (error.code === '23503') return json(res, 400, { error: 'Choose an existing user or group.' });
      if (error instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON.' });
      return json(res, error.status || 500, {
        error: error.status ? error.message : 'Central service unavailable. Check the server configuration.',
      });
    }
  }
  return { ...settings, handle };
}
