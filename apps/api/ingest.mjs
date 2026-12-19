import { requireValid } from './http.mjs';
import { randomUUID } from 'node:crypto';
import { outcomeFor, runFingerprint } from './evidence.mjs';
import { db, transaction } from './db.mjs';

const FAILED = new Set(['failed', 'timedOut', 'interrupted']);

function titleKey(titles, project) {
  return `${titles.join(' > ')}${project ? ` [${project}]` : ''}`;
}

export { outcomeFor, runFingerprint } from './evidence.mjs';

function metadataFor(value = {}) {
  const allowed = ['environment', 'build', 'commit', 'planId', 'planVersion'];
  requireValid(
    value && typeof value === 'object' && !Array.isArray(value),
    'Run metadata must be an object.',
  );
  const metadata = {};
  for (const key of allowed) {
    if (value[key] == null || value[key] === '') continue;
    requireValid(typeof value[key] === 'string' && value[key].length <= 240, `Invalid ${key} metadata.`);
    metadata[key] = value[key];
  }
  return metadata;
}

function qualityFor(value) {
  if (value == null) return {};
  requireValid(
    value && typeof value === 'object' && !Array.isArray(value),
    'Test quality must be an object.',
  );
  const quality = {};
  for (const [key, item] of Object.entries(value)) {
    requireValid(/^[a-zA-Z][a-zA-Z0-9_]{0,60}$/.test(key), 'Invalid test quality key.');
    requireValid(
      item === null || ['string', 'number', 'boolean', 'object'].includes(typeof item),
      'Invalid test quality value.',
    );
    let serialized;
    try {
      serialized = JSON.stringify(item);
    } catch {
      requireValid(false, 'Test quality must be JSON data.');
    }
    requireValid(serialized.length <= 8000, 'Test quality value is too long.');
    quality[key] = item;
  }
  return quality;
}

async function saveRun({ runId, project, startedAt, durationMs, source, rows, metadata = {} }) {
  requireValid(typeof runId === 'string' && runId.trim() && runId.length <= 240, 'Invalid run ID.');
  requireValid(Number.isFinite(Date.parse(startedAt)), 'Invalid run start date.');
  startedAt = new Date(startedAt).toISOString();
  requireValid(
    rows.every((r) => FAILED.has(r.status) || ['passed', 'skipped'].includes(r.status)),
    'Invalid check outcome.',
  );
  const fingerprint = runFingerprint({ project, startedAt, durationMs, source, metadata, rows });
  const passed = rows.filter((r) => ['passed', 'expected_failure'].includes(r.outcome)).length;
  const failed = rows.filter((r) => ['unexpected_failure', 'unexpected_pass'].includes(r.outcome)).length;
  const skipped = rows.filter((r) => r.status === 'skipped').length;
  const flaky = rows.filter((r) => r.flaky).length;
  const totalDuration = Math.round(durationMs) || rows.reduce((sum, r) => sum + r.durationMs, 0);

  let savedId = runId;
  await transaction(async (client) => {
    // Serialise identical evidence so two CI uploads cannot race into an overwrite.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [fingerprint]);
    await client.query('SELECT pg_advisory_xact_lock(1,hashtext($1))', [runId]);
    const existing = await client.query(
      'SELECT id,evidence_hash FROM runs WHERE id = $1 OR evidence_hash = $2 ORDER BY (id=$1) DESC LIMIT 1',
      [runId, fingerprint],
    );
    if (existing.rowCount) {
      requireValid(
        existing.rows[0].evidence_hash === fingerprint,
        'Run ID already holds different evidence.',
        409,
      );
      savedId = existing.rows[0].id;
      return;
    }
    await client.query(
      `INSERT INTO runs (id,project,started_at,duration_ms,status,total,passed,failed,flaky,skipped,source,evidence_hash,metadata)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        runId,
        project,
        startedAt,
        totalDuration,
        failed ? 'failed' : passed && !metadata.interrupted ? 'passed' : 'incomplete',
        rows.length,
        passed,
        failed,
        flaky,
        skipped,
        source,
        fingerprint,
        JSON.stringify(metadata),
      ],
    );
    for (const row of rows) {
      const inserted = await client.query(
        `INSERT INTO tests (run_id,test_key,file,title,project,status,expected_status,duration_ms,retries,error_message,error_stack,location,flaky,steps,case_id,outcome,quality)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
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
          row.flaky,
          JSON.stringify(row.steps || []),
          row.caseId,
          row.outcome,
          JSON.stringify(row.quality),
        ],
      );
      const testId = inserted.rows[0].id;
      for (const [index, attempt] of row.attempts.entries()) {
        await client.query(
          'INSERT INTO attempts (run_id,test_key,attempt,status,duration_ms,test_id,error_message) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [
            runId,
            row.testKey,
            index + 1,
            attempt.status,
            attempt.durationMs,
            testId,
            attempt.errorMessage ?? null,
          ],
        );
      }
      for (const file of row.artifacts) {
        await client.query(
          'INSERT INTO artifacts (run_id,test_key,name,path,content_type,test_id) VALUES ($1,$2,$3,$4,$5,$6)',
          [runId, row.testKey, file.name, file.path, file.contentType, testId],
        );
      }
    }
  });
  return {
    runId: savedId,
    total: rows.length,
    passed,
    failed,
    flaky,
    skipped,
    durationMs: totalDuration,
    fingerprint,
  };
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
          flaky: failedSome && final.status === 'passed' && test.expectedStatus !== 'failed',
          caseId: spec.id ?? titleKey([...titles, spec.title].filter(Boolean), project),
          outcome: outcomeFor(final.status, test.expectedStatus),
          quality: qualityFor(test.quality),
          attempts: results.map((r) => ({
            status: r.status,
            durationMs: Math.round(r.duration ?? 0),
            errorMessage: r.error?.message,
          })),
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
    runId: report.runId ?? runIdFor(startedAt),
    project: report.project ?? process.env.PACK_PROJECT ?? 'demo',
    startedAt,
    durationMs: report.stats?.duration ?? 0,
    source: 'playwright-json',
    metadata: metadataFor(report.metadata ?? {}),
    rows,
  });
}

// Normalized payload posted by the JCA QA Buddy reporter (packages/reporter).
export function ingestNormalized(payload, { interrupted = false } = {}) {
  const rows = (payload.tests ?? []).map((t) => {
    const attempts = (t.attempts ?? []).map((a) => ({
      status: a.status ?? 'failed',
      errorMessage: a.errorMessage,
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
      caseId:
        typeof t.caseId === 'string' && t.caseId.length <= 240 ? t.caseId : titleKey(titles, t.project ?? ''),
      outcome: outcomeFor(final.status, t.expectedStatus ?? 'passed'),
      quality: qualityFor(t.quality),
      durationMs: attempts.reduce((sum, a) => sum + a.durationMs, 0),
      retries: Math.max(0, attempts.length - 1),
      steps: Array.isArray(t.steps)
        ? t.steps.map(({ step, status, durationMs, healed, decision, replacement, exitAssertionRan }) => ({
            ...(typeof exitAssertionRan === 'boolean' ? { exitAssertionRan } : {}),
            ...(decision && typeof decision.choice === 'string' && typeof decision.policy === 'string'
              ? { decision: { choice: decision.choice.slice(0, 250), policy: decision.policy.slice(0, 30) } }
              : {}),
            ...(healed === true ? { healed: true } : {}),
            ...(healed === true && typeof replacement === 'string' ? { replacement: replacement.slice(0,180) } : {}),
            step: String(step),
            status: String(status),
            durationMs: Math.round(durationMs) || 0,
          }))
        : [],
      errorMessage: t.error?.message ?? final.errorMessage ?? null,
      errorStack: t.error?.stack ?? null,
      location: `${t.file ?? 'unknown'}:${t.line ?? 1}`,
      flaky: failedSome && final.status === 'passed' && t.expectedStatus !== 'failed',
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
    metadata: { ...metadataFor(payload.metadata ?? payload), ...(interrupted ? { interrupted: true } : {}) },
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

export async function getRun(id, baselineId = null) {
  const run = (await db.query('SELECT * FROM runs WHERE id = $1', [id])).rows[0];
  if (!run) return null;
  const [tests, artifacts, attempts, linked] = await Promise.all([
    db.query('SELECT * FROM tests WHERE run_id=$1 ORDER BY id', [id]),
    db.query('SELECT * FROM artifacts WHERE run_id=$1 ORDER BY id', [id]),
    db.query('SELECT * FROM attempts WHERE run_id=$1 ORDER BY test_id, attempt, id', [id]),
    db.query(
      `SELECT c.id, c.state->>'target' AS target, c.state->>'output' AS output,
       (rd->>'round')::int AS round, rd->>'delivery' AS delivery,
       rd->'workItem' AS "workItem", c.state->'receipts'->>(rd->>'round') AS receipt,
       c.state->>'mode' AS mode, c.state->>'execution' AS execution,
       c.state->'profiles' AS profiles, c.state->>'status' AS status
       FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(c.state->'results') rd
       WHERE rd->>'runId'=$1 LIMIT 1`,
      [id],
    ),
  ]);
  const campaign = linked.rows[0] || null;
  // Keep rounds within their campaign. Standalone suites must share a project,
  // input format and at least one check, including the source file and lane.
  const prior =
    baselineId && campaign
      ? await db.query(
          `SELECT r.* FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(c.state->'results') rd
         JOIN runs r ON r.id=rd->>'runId'
         WHERE c.id=$1 AND r.id=$2 AND (rd->>'round')::int<$3 LIMIT 1`,
          [campaign.id, baselineId, campaign.round],
        )
      : baselineId
        ? await db.query(
            `SELECT r.* FROM runs r
           WHERE r.id=$1 AND r.project=$3 AND r.source=$4 AND (r.started_at,r.id)<($5,$2)
             AND EXISTS(SELECT 1 FROM tests t JOIN tests p ON p.file=t.file AND p.project=t.project AND COALESCE(p.case_id,p.test_key)=COALESCE(t.case_id,t.test_key) WHERE t.run_id=$2 AND p.run_id=r.id)
             AND NOT EXISTS(SELECT 1 FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(c.state->'results') rd WHERE rd->>'runId'=r.id)`,
            [baselineId, id, run.project, run.source, run.started_at],
          )
        : campaign
          ? await db.query(
              `
    SELECT r.* FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(c.state->'results') rd
    JOIN runs r ON r.id=rd->>'runId'
    WHERE c.id=$1 AND (rd->>'round')::int<$2 ORDER BY (rd->>'round')::int DESC LIMIT 1`,
              [campaign.id, campaign.round],
            )
          : await db.query(
              `SELECT r.* FROM runs r
      WHERE r.project=$2 AND r.source=$3 AND (r.started_at,r.id)<($4,$1)
        AND EXISTS(SELECT 1 FROM tests t JOIN tests p ON p.file=t.file AND p.project=t.project AND COALESCE(p.case_id,p.test_key)=COALESCE(t.case_id,t.test_key)
          WHERE t.run_id=$1 AND p.run_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(c.state->'results') rd
          WHERE rd->>'runId'=r.id)
      ORDER BY r.started_at DESC, r.id DESC LIMIT 1`,
              [id, run.project, run.source, run.started_at],
            );
  const baseline = prior.rowCount
    ? {
        run: prior.rows[0],
        tests: (
          await db.query(
            'SELECT id,test_key,file,title,project,status,outcome,case_id,quality,duration_ms,flaky,retries FROM tests WHERE run_id=$1 ORDER BY id',
            [prior.rows[0].id],
          )
        ).rows,
      }
    : null;
  return { run, tests: tests.rows, artifacts: artifacts.rows, attempts: attempts.rows, baseline, campaign };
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
