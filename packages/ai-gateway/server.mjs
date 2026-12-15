import { createServer } from 'node:http';
import { SAVANT, assertLocalEndpoint, getSavantKey } from './config.mjs';

const PORT = Number(process.env.AI_GATEWAY_PORT ?? 4176);
const MAX_BODY = 10 * 1024 * 1024;

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function scrub(text, key) {
  return key ? String(text).split(key).join('[redacted]') : String(text);
}

function upstreamPath(pathname) {
  return pathname.replace(/^\/v1/, '');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

  try {
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/api/health')) {
      const endpoint = assertLocalEndpoint();
      return json(res, 200, {
        ok: true,
        provider: 'savant',
        endpoint: endpoint.origin,
        local: true,
        key: getSavantKey() ? 'available' : 'missing - run: npm run key:capture',
      });
    }

    if (!url.pathname.startsWith('/v1/')) {
      return json(res, 404, { error: 'Not found. Use /v1/chat/completions or /health.' });
    }

    // Enforced on every request: no public egress, even if misconfigured later.
    const endpoint = assertLocalEndpoint();
    const key = getSavantKey();
    if (!key) {
      return json(res, 503, { error: 'Savant API key missing. Run: npm run key:capture' });
    }

    const target = `${endpoint.origin}/v1${upstreamPath(url.pathname)}${url.search}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SAVANT.timeoutMs);
    try {
      const upstream = await fetch(target, {
        method: req.method,
        headers: {
          'content-type': req.headers['content-type'] ?? 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : await body(req),
        signal: controller.signal,
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'application/json',
      });
      res.end(scrub(text, key));
    } catch (err) {
      const message = err.name === 'AbortError' ? 'Savant request timed out' : `Savant unreachable at ${endpoint.origin}`;
      json(res, 504, { error: scrub(message, key) });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    json(res, 500, { error: scrub(err.message, getSavantKey()) });
  }
});

try {
  const endpoint = assertLocalEndpoint();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[ai-gateway] listening on http://127.0.0.1:${PORT}`);
    console.log(`[ai-gateway] Savant endpoint: ${endpoint.origin} (local network enforced)`);
    console.log(`[ai-gateway] key: ${getSavantKey() ? 'available' : 'missing - run: npm run key:capture'}`);
  });
} catch (err) {
  console.error(`[ai-gateway] ${err.message}`);
  process.exit(1);
}
