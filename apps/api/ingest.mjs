import { randomUUID } from 'node:crypto';
import { db, transaction } from './db.mjs';

const FAILED = new Set(['failed', 'timedOut', 'interrupted']);

function titleKey(titles, project) {
  return `${titles.join(' > ')}${project ? ` [${project}]` : ''}`;
}

async function saveRun({ runId, project, startedAt, durationMs, source, rows }) {
  const passed = rows.filter((r) => r.status === 'passed').length;
  const failed = rows.filter((r) => FAILED.has(r.status)).length;
  const skipped = rows.filter((r) => r.status === 'skipped').length;
  const flaky = rows.filter((r) => r.flaky).length;
  const totalDuration = Math.round(durationMs) || rows.reduce((sum, r) => sum + r.durationMs, 0);

  await transaction(async (client) => {
    await client.query('DELETE FROM runs WHERE id = $1', [runId]);
    await client.query(
      `INSERT INTO runs (id,project,started_at,duration_ms,status,total,passed,failed,flaky,skipped,source)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        runId,
        project,
        startedAt,
        totalDuration,
        failed ? 'failed' : 'passed',
        rows.length,
        passed,
        failed,
        flaky,
        skipped,
        source,
      ],
    );
    for (const row of rows) {
      await client.query(
        `INSERT INTO tests (run_id,test_key,file,title,project,status,expected_status,duration_ms,retries,error_message,error_stack,location)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          runId,
          row.testKey,
          row.file,
          row.title,
          row.project,
          row.status,
          row.expectedStatus,
          row.durationMs,
          row.retries,
          row.errorMessage,
          row.errorStack,
          row.location,
        ],
      );
      for (const [index, attempt] of row.attempts.entries()) {
        await client.query(
          'INSERT INTO attempts (run_id,test_key,attempt,status,duration_ms) VALUES ($1,$2,$3,$4,$5)',
          [runId, row.testKey, index + 1, attempt.status, attempt.durationMs],
        );
      }
      for (const file of row.artifacts) {
        await client.query(
          'INSERT INTO artifacts (run_id,test_key,name,path,content_type) VALUES ($1,$2,$3,$4,$5)',
          [runId, row.testKey, file.name, file.path, file.contentType],
        );
      }
    }
  });
  return { runId, total: rows.length, passed, failed, flaky, skipped, durationMs: totalDuration };
}

function runIdFor(startedAt) {
  const ts = Date.parse(startedAt);
  return `run-${Number.isFinite(ts) ? ts : Date.now()}-${randomUUID().slice(0, 6)}`;
}

// Playwright's built-in JSON reporter format.
export function ingestPlaywrightJson(report) {
  const rows = [];
  const walk = (suite, trail) => {
    const titles = suite.title && suite.title !== suite.file ? [...trail, suite.title] : trail;
    for (const spec of suite.specs ?? []) {
      const file = spec.file ?? suite.file ?? 'unknown';
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        if (results.length === 0) continue;
        const project = test.projectName ?? '';
        const final = results[results.length - 1];
        const failedSome = results.some((r) => FAILED.has(r.status));
        rows.push({
          testKey: titleKey([...titles, spec.title].filter(Boolean), project),
          file,
          title: spec.title,
          project,
          status: final.status,
          expectedStatus: test.expectedStatus ?? 'passed',
          durationMs: results.reduce((sum, r) => sum + Math.round(r.duration ?? 0), 0),
          retries: results.length - 1,
          errorMessage: final.error?.message ?? null,
          errorStack: final.error?.stack ?? null,
          location: `${file}:${spec.line ?? 1}`,
          flaky: failedSome && final.status === 'passed',
          attempts: results.map((r) => ({ status: r.status, durationMs: Math.round(r.duration ?? 0) })),
          artifacts: (final.attachments ?? []).map((a) => ({
            name: a.name,
            path: a.path ?? null,
            contentType: a.contentType ?? null,
          })),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, titles);
  };
  for (const suite of report.suites ?? []) walk(suite, []);

  const startedAt = report.stats?.startTime ?? new Date().toISOString();
  return saveRun({
    runId: runIdFor(startedAt),
    project: process.env.PACK_PROJECT ?? 'demo',
    startedAt,
    durationMs: report.stats?.duration ?? 0,
    source: 'playwright-json',
    rows,
  });
}

// Normalized payload posted by the JCA QA Buddy reporter (packages/reporter).
export function ingestNormalized(payload) {
  const rows = (payload.tests ?? []).map((t) => {
    const attempts = (t.attempts ?? []).map((a) => ({
      status: a.status ?? 'failed',
      durationMs: Math.round(a.durationMs ?? 0),
    }));
    const final = attempts[attempts.length - 1] ?? { status: t.status ?? 'failed' };
    const failedSome = attempts.some((a) => FAILED.has(a.status));
    const titles = (t.titlePath ?? [t.file, t.title]).filter((x) => x && x !== t.file);
    return {
      testKey: titleKey(titles, t.project ?? ''),
      file: t.file ?? 'unknown',
      title: t.title ?? titles[titles.length - 1] ?? 'unknown',
      project: t.project ?? '',
      status: final.status,
      expectedStatus: t.expectedStatus ?? 'passed',
      durationMs: attempts.reduce((sum, a) => sum + a.durationMs, 0),
      retries: Math.max(0, attempts.length - 1),
      errorMessage: t.error?.message ?? null,
      errorStack: t.error?.stack ?? null,
      location: `${t.file ?? 'unknown'}:${t.line ?? 1}`,
      flaky: failedSome && final.status === 'passed',
      attempts,
      artifacts: (t.artifacts ?? []).map((a) => ({
        name: a.name,
        path: a.path ?? null,
        contentType: a.contentType ?? null,
      })),
    };
  });

  return saveRun({
    runId: payload.runId ?? runIdFor(payload.startedAt ?? new Date().toISOString()),
    project: payload.project ?? process.env.PACK_PROJECT ?? 'demo',
    startedAt: payload.startedAt ?? new Date().toISOString(),
    durationMs: payload.durationMs ?? 0,
    source: 'pack-reporter',
    rows,
  });
}

export function ingest(report) {
  if (Array.isArray(report?.tests)) return ingestNormalized(report);
  if (Array.isArray(report?.suites)) return ingestPlaywrightJson(report);
  throw new Error('Unrecognized report: expected Playwright JSON (suites) or JCA QA Buddy payload (tests)');
}

export async function listRuns(limit = 25) {
  return (await db.query('SELECT * FROM runs ORDER BY started_at DESC LIMIT $1', [limit])).rows;
}

export async function getRun(id) {
  const run = (await db.query('SELECT * FROM runs WHERE id = $1', [id])).rows[0];
  if (!run) return null;
  const tests = (
    await db.query('SELECT * FROM tests WHERE run_id = $1 ORDER BY status DESC, title ASC', [id])
  ).rows;
  const artifacts = (await db.query('SELECT * FROM artifacts WHERE run_id = $1', [id])).rows;
  return { run, tests, artifacts };
}

// Flake score: fraction of runs where a test both passed and failed (across
// retries). Portable SQL; works unchanged on Postgres.
export async function flakeScores() {
  return (
    await db.query(
      `WITH outcomes AS (
         SELECT test_key, run_id,
                MAX(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passed_any,
                MAX(CASE WHEN status IN ('failed', 'timedOut', 'interrupted') THEN 1 ELSE 0 END) AS failed_any
         FROM attempts
         GROUP BY test_key, run_id
       )
       SELECT test_key,
              COUNT(*)::int AS runs,
              SUM(CASE WHEN passed_any = 1 AND failed_any = 1 THEN 1 ELSE 0 END)::int AS flaky_runs,
              ROUND(1.0 * SUM(CASE WHEN passed_any = 1 AND failed_any = 1 THEN 1 ELSE 0 END) / COUNT(*), 3) AS flake_score
       FROM outcomes
       GROUP BY test_key
       HAVING bool_or(passed_any = 1 AND failed_any = 1)
       ORDER BY flake_score DESC, runs DESC`,
    )
  ).rows;
}

export async function testHistory(testKey) {
  const attempts = (
    await db.query(
      `SELECT a.run_id, a.attempt, a.status, a.duration_ms, r.started_at, r.id AS run
       FROM attempts a JOIN runs r ON r.id = a.run_id
       WHERE a.test_key = $1
       ORDER BY r.started_at DESC, a.attempt ASC`,
      [testKey],
    )
  ).rows;
  const flake = (await flakeScores()).find((f) => f.test_key === testKey) ?? null;
  return { testKey, flake, attempts };
}

export async function summary() {
  const runs = (await db.query('SELECT COUNT(*)::int AS n FROM runs', [])).rows[0].n;
  const tests = (await db.query('SELECT COUNT(*)::int AS n FROM tests', [])).rows[0].n;
  const retried = (
    await db.query('SELECT COUNT(DISTINCT test_key)::int AS n FROM tests WHERE retries > 0', [])
  ).rows[0].n;
  const last = (await db.query('SELECT * FROM runs ORDER BY started_at DESC LIMIT 1', [])).rows[0] ?? null;
  return { runs, tests, retriedTests: retried, lastRun: last };
}
