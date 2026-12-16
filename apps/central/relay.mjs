// A runner supplies one HTTPS long poll at a time. Only paired project workers
// can dispatch typed runner operations. Never repeat a delivered action.
import { randomUUID } from 'node:crypto';
import { requireValid as check } from '../api/http.mjs';

function send(res, value) {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

export function runnerRelay() {
  const tickets = new Map();
  const links = new Map();
  function release(owner, token) {
    const link = links.get(token);
    if (!link || !link.owners.delete(owner)) return;
    if (link.job?.owner === owner) link.job.finish();
    if (!link.owners.size) {
      link.waiting?.({ disconnected: true });
      links.delete(token);
    }
  }
  function remove(code, keep = false) {
    const ticket = tickets.get(code);
    if (!ticket) return;
    clearTimeout(ticket.timer);
    tickets.delete(code);
    if (!keep && ticket.token) release(ticket.owner, ticket.token);
  }
  function allow(owner, token) {
    check(/^[a-f0-9]{64}$/.test(token), 'Invalid runner connection.');
    if (!links.has(token)) links.set(token, { owners: new Set() });
    links.get(token).owners.add(owner);
  }
  function deliver(link) {
    const job = link.job;
    if (!job || !link.waiting || job.delivered) return;
    job.delivered = true;
    link.waiting(job.message);
  }
  async function exchange(owner, { op, code, id, kind, token, command, timeout }) {
    if (op === 'prepare') {
      for (const [previous, ticket] of tickets)
        if (ticket.owner === owner && ticket.id === id) remove(previous);
      check(tickets.size < 1000 && !tickets.has(code), 'Too many pending runners.', 429);
      const timer = setTimeout(() => remove(code), 600000);
      timer.unref();
      tickets.set(code, { owner, id, kind, timer, expires: Date.now() + 600000 });
      return;
    }
    if (op === 'cancel') {
      if (tickets.get(code)?.owner === owner) remove(code);
      return;
    }
    if (op === 'claim') {
      const ticket = tickets.get(code);
      check(ticket?.owner === owner && ticket.expires > Date.now(), 'Pairing code expired.', 410);
      check(ticket.token, 'Start the runner and wait for it to connect, then verify again.', 425);
      remove(code, true);
      return ticket.token;
    }
    if (op === 'restore') return allow(owner, token);
    if (op === 'remove') return release(owner, token);
    const link = links.get(token);
    check(op === 'request' && link?.owners.has(owner), 'Runner is disconnected.', 503);
    check(!link.job, 'Runner is busy.', 409);
    return new Promise((resolve, reject) => {
      const job = {
        owner,
        message: { id: randomUUID(), command },
        finish(reply) {
          if (link.job !== job) return;
          clearTimeout(job.timer);
          delete link.job;
          if (reply) resolve(reply);
          else
            reject(
              Object.assign(
                Error('Runner offline or response timed out. Check the desktop before retrying.'),
                { status: 503 },
              ),
            );
        },
      };
      job.timer = setTimeout(() => job.finish(), timeout);
      link.job = job;
      deliver(link);
    });
  }
  async function handle(req, res, path, readBody) {
    check(
      req.method === 'POST' &&
        !req.headers.origin &&
        !req.headers.cookie &&
        req.headers['content-type'] === 'application/json',
      'Use the runner client.',
      403,
    );
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    check(token, 'Runner identity required.', 401);
    if (path === '/api/runner/link') {
      const { code, id, kind } = JSON.parse((await readBody(req, 1024)) || '{}') || {};
      const ticket = tickets.get(code);
      check(
        ticket &&
          !ticket.token &&
          ticket.expires > Date.now() &&
          ticket.id === id &&
          ticket.kind === kind &&
          !links.has(token),
        'Pairing rejected.',
        401,
      );
      ticket.token = token;
      allow(ticket.owner, token);
      return send(res, { accepted: true });
    }
    const link = links.get(token);
    check(path === '/api/runner/poll' && link, 'Runner has no active assignment.', 401);
    const reply = JSON.parse((await readBody(req, 16 * 1024 * 1024)) || '{}');
    check(links.get(token) === link && !link.waiting, 'Another connection is active.', 409);
    if (reply?.id && link.job?.delivered && reply.id === link.job.message.id) {
      check(
        Number.isInteger(reply.status) &&
          reply.status >= 200 &&
          reply.status <= 599 &&
          reply.data &&
          typeof reply.data === 'object',
        'Invalid runner response.',
      );
      link.job.finish({ status: reply.status, data: reply.data });
    }
    if (res.destroyed) return;
    const timer = setTimeout(() => finish({}), 15000);
    function finish(message) {
      clearTimeout(timer);
      if (link.waiting === finish) delete link.waiting;
      if (message && !res.destroyed) send(res, message);
    }
    res.once('close', () => finish());
    link.waiting = finish;
    deliver(link);
  }
  function attach(child) {
    child.on('message', async ({ relay, request }) => {
      if (!relay) return;
      const respond = (value) => {
        if (child.connected) child.send({ relay, ...value }, () => {});
      };
      try {
        respond({ result: await exchange(child, request) });
      } catch (err) {
        respond({ error: err.status ? err.message : 'Runner request failed.', status: err.status || 503 });
      }
    });
    child.once('exit', () => {
      for (const [code, ticket] of tickets) if (ticket.owner === child) remove(code);
      for (const token of links.keys()) release(child, token);
    });
  }
  return { attach, handle };
}
