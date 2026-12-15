import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { report } from './reports.mjs';
import { campaigns, recover } from './campaigns.mjs';
await recover();
import { ingest, listRuns, getRun, flakeScores, testHistory, summary } from './ingest.mjs';

const PORT = Number(process.env.API_PORT ?? 4174);
const MAX_BODY = 50 * 1024 * 1024;

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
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
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = url.pathname;

  try {
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
    )
      return json(res, 403, { error: 'Use the local dashboard.' });
    const evidence = path.match(/^\/api\/evidence\/([a-f0-9-]{36}\.png)$/);
    if (req.method === 'GET' && evidence) {
      const bytes = await readFile('data/evidence/' + evidence[1]).catch(() => null);
      if (!bytes) return json(res, 404, { error: 'Evidence not found.' });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(bytes);
    }
    if (/^\/api\/(studio|auth|learn|campaigns|record|supervise)(\/|$)/.test(path)) {
      if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json'))
        return json(res, 415, { error: 'JSON required' });
      const input = req.method === 'POST' ? await body(req) : {};
      return json(res, 200, await campaigns(req.method, path, input, req.headers.authorization));
    }

    if (req.method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
    if (req.method === 'GET' && path === '/api/reports')
      return json(res, 200, await report(url.searchParams));
    if (req.method === 'GET' && path === '/api/summary') return json(res, 200, await summary());
    if (req.method === 'GET' && path === '/api/flakes') return json(res, 200, await flakeScores());

    if (req.method === 'GET' && path === '/api/runs') {
      return json(res, 200, await listRuns(Number(url.searchParams.get('limit') ?? 25)));
    }

    if (req.method === 'POST' && path === '/api/runs') {
      const result = await ingest(await body(req));
      return json(res, 201, result);
    }

    const runMatch = path.match(/^\/api\/runs\/([^/]+)$/);
    if (req.method === 'GET' && runMatch) {
      const run = await getRun(decodeURIComponent(runMatch[1]));
      return run ? json(res, 200, run) : json(res, 404, { error: 'Run not found' });
    }

    const testMatch = path.match(/^\/api\/tests\/(.+)$/);
    if (req.method === 'GET' && testMatch) {
      return json(res, 200, await testHistory(decodeURIComponent(testMatch[1])));
    }

    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = err?.status ?? (err instanceof SyntaxError ? 400 : 500);
    return json(res, status, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[api] listening on http://127.0.0.1:${PORT}`);
});
