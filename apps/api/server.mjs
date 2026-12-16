import { startSync } from './confluence.mjs';
import { db } from './db.mjs';
import { shareKnowledge } from './knowledge.mjs';
import { readTeam, authenticateMember, authorize } from './access.mjs';
import { intelligence, report as applicationReport } from './intelligence.mjs';
import { advise } from './advisor.mjs';
import { saveTest, listTests } from './library.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { learnSystem, approveKnowledge, getKnowledge } from './knowledge.mjs';
import { coveragePreview } from './planner.mjs';
import { approveVisual, readVisual } from './visual.mjs';
import { report } from './reports.mjs';
import { campaigns, recover } from './campaigns.mjs';
shareKnowledge(db);
await recover();
startSync(db, applicationReport);
import { ingest, listRuns, getRun, flakeScores, testHistory, summary } from './ingest.mjs';

const team = readTeam();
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
    const callback = req.method === 'POST' && /^\/api\/campaigns\/[a-f0-9-]{36}\/ready$/.test(path);
    const member =
      callback || path === '/api/health'
        ? { role: 'manager' }
        : authenticateMember(team, req.headers.authorization);
    if (!['/api/intelligence', '/api/supervise', '/api/campaigns'].includes(path))
      authorize(member, req.method, path);
    if (path === '/api/knowledge/get' && req.method === 'GET')
      return json(res, 200, await getKnowledge({ target: url.searchParams.get('target') }));
    if (path === '/api/library' && req.method === 'GET') return json(res, 200, await listTests());
    const actions = new Map([
      ['/api/library', saveTest],
      ['/api/intelligence', intelligence],
      ['/api/advisor', advise],
      ['/api/knowledge/learn', learnSystem],
      ['/api/knowledge/get', getKnowledge],
      ['/api/knowledge/approve', approveKnowledge],
      ['/api/coverage', (v) => coveragePreview(v.script, v.mode, v.target, v.profiles)],
    ]);
    if (req.method === 'POST' && actions.has(path)) {
      if (!req.headers['content-type']?.startsWith('application/json'))
        return json(res, 415, { error: 'JSON required' });
      const payload = await body(req);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return json(res, 400, { error: 'Send a JSON object.' });
      authorize(member, req.method, path, payload);
      if (path === '/api/intelligence' && member.name) payload.author = member.name;
      return json(res, 200, await actions.get(path)(payload));
    }
    const visual = path.match(/^\/api\/campaigns\/([a-f0-9-]{36})\/visual\/(\d+)\/(\d+)(\/approve)?$/);
    if (visual) {
      const info = { campaignId: visual[1], round: Number(visual[2]), index: Number(visual[3]) };
      if (visual[4] && req.method === 'POST' && req.headers['content-type']?.startsWith('application/json'))
        return json(res, 200, await approveVisual(info));
      if (!visual[4] && req.method === 'GET') {
        const bytes = await readVisual(info);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(bytes);
      }
      return json(res, 405, { error: 'Use GET for previews or POST JSON to approve.' });
    }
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
      authorize(member, req.method, path, input);
      const result = await campaigns(req.method, path, input, req.headers.authorization);
      if (path === '/api/studio') result.member = member;
      return json(res, 200, result);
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
      const run = await getRun(decodeURIComponent(runMatch[1]), url.searchParams.get('baseline'));
      return run ? json(res, 200, run) : json(res, 404, { error: 'Run not found' });
    }

    const testMatch = path.match(/^\/api\/tests\/(.+)$/);
    if (req.method === 'GET' && testMatch) {
      return json(res, 200, await testHistory(decodeURIComponent(testMatch[1])));
    }

    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = err?.status ?? (err instanceof SyntaxError ? 400 : 500);
    if (status === 401 && team) res.setHeader('WWW-Authenticate', 'Basic realm="QA Buddy"');
    return json(res, status, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[api] listening on http://127.0.0.1:${PORT}`);
});
