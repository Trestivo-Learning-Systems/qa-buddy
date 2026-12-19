import { issueChannels } from './issue-channels.mjs';
import { components, installComponent } from './components.mjs';
import { planningBackend, pairing, projectRunner, restorePairings, stopPairingTunnels } from './pairing.mjs';
import { pairedRunner } from './sessions.mjs';
import { setupStatus, setupPrepare } from './setup-wizard.mjs';
import { maintenance } from './maintenance.mjs';
import { requireValid } from './http.mjs';
import { startSync } from './confluence.mjs';
import { db } from './db.mjs';
import { shareKnowledge } from './knowledge.mjs';
import { localAccount } from './local-account.mjs';
import { readTeam, authenticateMember, authorize } from './access.mjs';
import { intelligence, report as applicationReport } from './intelligence.mjs';
import { advise } from './advisor.mjs';
import { projectLearning } from './project-learning.mjs';
import { saveTest, listTests } from './library.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { learnSystem, approveKnowledge, getKnowledge } from './knowledge.mjs';
import { coveragePreview, verifyTabPlan } from './planner.mjs';
import { approveVisual, readVisual, ensureVisualTable } from './visual.mjs';
import { report } from './reports.mjs';
import { campaigns, recover } from './campaigns.mjs';
import { supportService } from './support.mjs';
const worker = process.env.QA_WORKER_SECRET;
if (worker) {
  process.once('disconnect', () => process.exit(0));
  if (
    process.env.QA_WORKER_SCHEMA &&
    (await db.query('SELECT current_schema() AS schema')).rows[0].schema !== process.env.QA_WORKER_SCHEMA
  )
    throw Error('Invalid project database configuration.');
}
shareKnowledge(db);
await ensureVisualTable(db);
// Keep SSH child processes scoped to this API process, including launcher restarts.
process.once('exit', stopPairingTunnels);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
await restorePairings();
await recover();
startSync(db, applicationReport);
import { ingest, listRuns, getRun, flakeScores, testHistory, summary } from './ingest.mjs';

const team = readTeam();
const PORT = Number(process.env.API_PORT ?? 4174);
const account = team || worker ? null : await localAccount(db, PORT);
const MAX_BODY = 50 * 1024 * 1024;

const issues = issueChannels();
const support = supportService();

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function body(req, limit = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// A fixed method per action keeps pairing and restore operations off GET routes.
const operations = new Map([
  ['/api/components/install', ['POST', (_, input, member) => installComponent(input, member)]],
  ['/api/setup/status', ['GET', () => setupStatus()]],
  ['/api/setup/prepare', ['POST', () => setupPrepare()]],
  ['/api/pairing', ['GET', pairing]],
  ['/api/pairing/start', ['POST', pairing]],
  ['/api/pairing/finish', ['POST', pairing]],
  ['/api/pairing/verify', ['POST', pairing]],
  ['/api/pairing/disconnect', ['POST', pairing]],
  ['/api/maintenance', ['GET', maintenance]],
  ['/api/maintenance/diagnostic', ['GET', maintenance]],
  ['/api/maintenance/backup', ['POST', maintenance]],
  ['/api/maintenance/restore-check', ['POST', maintenance]],
  ['/api/maintenance/restore', ['POST', maintenance]],
]);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = url.pathname;

  try {
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
    )
      return json(res, 403, { error: 'Use the local dashboard.' });
    let delegated;
    if (worker) {
      requireValid(req.headers['x-qa-worker'] === worker, 'Use the central dashboard.', 403);
      delegated = JSON.parse(Buffer.from(req.headers['x-qa-identity'], 'base64url').toString());
      requireValid(
        ['manager', 'tester', 'viewer'].includes(delegated.role) && !path.startsWith('/api/account'),
        'Invalid project access.',
        403,
      );
      if (/^\/api\/(maintenance|pairing|components\/install|setup\/prepare)(\/|$)/.test(path))
        requireValid(delegated.admin, 'Only server administrators manage this installation.', 403);
    }
    if (path === '/api/account' || path.startsWith('/api/account/')) {
      if (team) {
        requireValid(path === '/api/account' && req.method === 'GET', 'Team sign-in is configured.', 403);
        return json(res, 200, { mode: 'team' });
      }
      let input = {};
      if (req.method === 'POST') {
        requireValid(
          req.headers['content-type']?.split(';')[0].trim() === 'application/json',
          'Send JSON.',
          415,
        );
        input = await body(req, 8192);
        requireValid(input && typeof input === 'object' && !Array.isArray(input), 'Send a JSON object.');
      }
      return json(res, 200, await account.handle(req, res, path, input));
    }
    const callback = req.method === 'POST' && /^\/api\/campaigns\/[a-f0-9-]{36}\/ready$/.test(path);
    const member =
      delegated ||
      (callback || path === '/api/health'
        ? { role: 'manager' }
        : team
          ? authenticateMember(team, req.headers.authorization)
          : await account.authenticate(req));
    if (!['/api/intelligence', '/api/supervise', '/api/campaigns'].includes(path))
      authorize(member, req.method, path);
    if (
      (path.startsWith('/api/downloads/') || path === '/api/components') &&
      (await components(req, res, path, member, json, worker ? process.env.QA_DOWNLOADS : undefined))
    )
      return;
    if (operations.has(path)) {
      const [method, handle] = operations.get(path);
      requireValid(member.role === 'manager', 'Only managers can change or inspect this installation.', 403);
      requireValid(req.method === method, 'Use ' + method + ' for this action.', 405);
      let input = {};
      if (method === 'POST') {
        requireValid(
          req.headers['content-type']?.split(';')[0].trim() === 'application/json',
          'Send JSON.',
          415,
        );
        input = await body(req);
        requireValid(input && typeof input === 'object' && !Array.isArray(input), 'Send a JSON object.');
      }
      if (path === '/api/pairing/disconnect') {
        const active = await db.query(
          "SELECT 1 FROM campaigns WHERE state->>'target' = $1 AND state->>'status' IN ('testing','reporting') LIMIT 1",
          [input.target],
        );
        requireValid(!active.rowCount, 'Finish the active campaign before disconnecting its runner.', 409);
      }
      return json(res, 200, await handle(path, input, member));
    }
    if (path === '/api/knowledge/get' && req.method === 'GET')
      return json(res, 200, await getKnowledge({ target: url.searchParams.get('target') }));
    if (path === '/api/support') {
      const device = url.searchParams.get('device');
      requireValid(!device || /^[a-f0-9-]{36}$/i.test(device), 'Invalid reporting device.');
      const reporter = { ...member, device };
      if (req.method === 'GET') return json(res, 200, await support.get(reporter));
      requireValid(req.method === 'POST', 'Use GET or POST for issue reporting.', 405);
      requireValid(req.headers['content-type']?.split(';')[0].trim() === 'application/json', 'Send JSON.', 415);
      const input = await body(req, 2 * 1024 * 1024);
      requireValid(input && typeof input === 'object' && !Array.isArray(input), 'Send a JSON object.');
      authorize(member, req.method, path, input);
      return json(res, 201, await support.create(reporter, input));
    }
    if (path === '/api/library' && req.method === 'GET') return json(res, 200, await listTests());
    const actions = new Map([
      ['/api/research', (v) => projectLearning(v,member)],
      ['/api/library', saveTest],
      ['/api/intelligence', intelligence],
      ['/api/advisor', advise],
      ['/api/knowledge/learn', learnSystem],
      ['/api/knowledge/get', getKnowledge],
      ['/api/knowledge/approve', approveKnowledge],
      ['/api/learn/backend', (v) => planningBackend(v.target)],
      ['/api/coverage', async (v) => {
        await verifyTabPlan(v.target, v.script, v.mode);
        return coveragePreview(v.script, v.mode, v.target, v.profiles);
      }],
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
      if (worker && path === '/api/campaigns' && req.method === 'POST' && pairedRunner(input.target)) {
        const ready = await pairing('/api/pairing/verify', { target: input.target });
        requireValid(!ready.busy, 'Runner busy. Retry after the current run.', 409);
        requireValid(ready.configured, 'The runner no longer has this application.', 409);
      }
      if (path === '/api/studio/issues' && req.method === 'POST')
        return json(res, 200, await issues.handle(member, input));
      const result = await campaigns(req.method, path, input, req.headers.authorization, member.name);
      if (path === '/api/studio') {
        result.member = member;
        if (member.role === 'manager' && member.admin !== false) result.issueChannels = issues.channels;
      }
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
    if (res.headersSent) return res.destroy();
    const status = err?.status ?? (err instanceof SyntaxError ? 400 : 500);
    if (status === 401 && team) res.setHeader('WWW-Authenticate', 'Basic realm="QA Buddy"');
    return json(res, status, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  if (worker) {
    process.on('message', async ({ id, target, assignment, relay }) => {
      if (relay) return;
      try {
        process.send({ id, result: await projectRunner(target, assignment) });
      } catch (error) {
        process.send({ id, error: error.status ? error.message : 'Could not save runner assignment.' });
      }
    });
    return process.send({ port: server.address().port });
  }
  console.log(`[api] listening on http://127.0.0.1:${PORT}`);
});
