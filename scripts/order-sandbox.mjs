import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

// Reference implementation for synthetic orders only. No customer databases.
export async function orderSandbox() {
  const token = randomUUID();
  const orders = new Map();
  const retired = new Set();
  let fixed = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const reply = (code, body = {}) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.headers.host !== new URL(target).host) return reply(403);
      const url = new URL(req.url, target);
      if (req.method === 'GET' && url.pathname === '/') {
        res.setHeader('content-type', 'text/html');
        return res.end(`<!doctype html><html lang="en"><title>Order sandbox</title>
          <h1>Submit a test order</h1><form method="post" action="/submit">
          <label>Reference <input name="reference" required></label><button>Submit order</button></form></html>`);
      }
      if (req.method === 'GET' && url.pathname === '/health') return reply(200, { ready: true });
      if (url.pathname !== '/submit' && req.headers.authorization !== 'Bearer ' + token)
        return reply(403);
      if (req.method === 'GET' && url.pathname === '/shipment') {
        const id = url.searchParams.get('reference');
        return orders.has(id) ? reply(200, { shipped: orders.get(id) }) : reply(404);
      }
      if (req.method !== 'POST') return reply(405);
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return reply(413);
      }
      if (url.pathname === '/submit') {
        const id = new URLSearchParams(body).get('reference');
        if (req.headers.origin !== new URL(target).origin || !orders.has(id)) return reply(403);
        orders.set(id, fixed);
        res.setHeader('content-type', 'text/html');
        return res.end('<html lang="en"><title>Receipt</title><h1>Submitted</h1></html>');
      }
      if (url.pathname !== '/fixtures') return reply(404);
      const { namespace, action, target: requested } = JSON.parse(body);
      if (requested !== target || !/^qa-[a-f0-9-]{36}$/.test(namespace) ||
          !['setup','cleanup'].includes(action) ||
          req.headers['idempotency-key'] !== namespace + '-' + action) return reply(400);
      if (action === 'cleanup') {
        orders.delete(namespace);
        retired.add(namespace);
      } else {
        if (retired.has(namespace)) return reply(409);
        if (!orders.has(namespace)) orders.set(namespace, false);
      }
      reply(200, { namespace, action, ok: true });
    } catch { reply(400); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const target = 'http://127.0.0.1:' + server.address().port + '/';
  return { token, target, fix: () => { fixed = true; }, active: () => orders.size,
    close: () => server.close(), cleaned: () => retired.size };
}
