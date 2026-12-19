import { requireValid } from './http.mjs';

const FAILED = "('failed','timedOut','interrupted')";
const daysAllowed = new Map([
  ['7', 7],
  ['30', 30],
  ['90', 90],
  ['all', null],
]);

function filters(query) {
  const days = query.get('days') ?? '30';
  const project = query.get('project') || null;
  const target = query.get('target') || null;
  const cursor = query.get('cursor') || null;
  const limit = Number(query.get('limit') ?? 100);
  requireValid(daysAllowed.has(days), 'Choose 7, 30, 90 or all days.');
  requireValid(!project || project.length <= 120, 'Project filter is too long.');
  requireValid(!target || target.length <= 240, 'Target filter is too long.');
  requireValid(
    Number.isInteger(limit) && limit >= 1 && limit <= 5000,
    'Choose a run page size from 1 to 5,000.',
  );
  let after = null;
  if (cursor) {
    try {
      after = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
      requireValid(false, 'Invalid run cursor.');
    }
    requireValid(
      after && typeof after.startedAt === 'string' && typeof after.runId === 'string',
      'Invalid run cursor.',
    );
  }
  return { days, project, target, limit, after };
}

const scopeFor = (previous) => `
WITH campaign_runs AS (
 SELECT c.id::text campaign_id,c.state->>'name' campaign_name,c.state->>'target' target,
        c.state->>'mode' campaign_mode,c.state->'profiles' profiles,r->>'runId' run_id,r->>'round' campaign_round
 FROM campaigns c CROSS JOIN LATERAL jsonb_array_elements(COALESCE(c.state->'results','[]'::jsonb)) r
), scope AS (
 SELECT r.*,c.campaign_id,c.campaign_round,c.campaign_name,c.target,c.campaign_mode,c.profiles
 FROM runs r LEFT JOIN campaign_runs c ON c.run_id=r.id
 WHERE ($1::int IS NULL OR (
   r.started_at >= to_char((now() AT TIME ZONE 'UTC') - ($1::int * ${previous ? 2 : 1} * interval '1 day'),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   AND r.started_at < to_char((now() AT TIME ZONE 'UTC') - ($1::int * ${previous ? 1 : 0} * interval '1 day'),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 ))
   AND ($2::text IS NULL OR r.project=$2) AND ($3::text IS NULL OR c.target=$3)
)`;
const scoped = scopeFor(false);
const get = (db, sql, values) => db.query(sql, values).then((result) => result.rows);

export function formatReport(filter, datasets) {
  const [
    summary,
    trends,
    lanes,
    hotspots,
    slow,
    flaky,
    runs,
    actions,
    comparisons,
    projects = [],
    targets = [],
    prior = [],
    recovery = [],
  ] = datasets;
  const regressions = comparisons.filter((c) => c.kind).slice(0, 30);
  const total = summary[0] || {
    runs: 0,
    checks: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    duration_ms: 0,
    latest_at: null,
    first_passed: 0,
    first_scored: 0,
  };
  const last = runs.at(-1);
  const nextCursor =
    runs.length === filter.limit && last
      ? Buffer.from(JSON.stringify({ startedAt: last.startedAt, runId: last.runId })).toString('base64url')
      : null;
  return {
    previous: prior[0] ?? null,
    recovery: recovery[0] || null,
    filters: { days: filter.days, project: filter.project, target: filter.target },
    summary: {
      ...total,
      pass_rate:
        Number(total.passed) + Number(total.failed)
          ? Math.round((1000 * total.passed) / (Number(total.passed) + Number(total.failed))) / 10
          : null,
    },
    trends: trends.reverse(),
    lanes,
    hotspots,
    slow,
    flaky,
    runs,
    actions,
    regressions,
    noBaseline: comparisons.length === 0,
    projects,
    targets,
    page: { returned: runs.length, limit: filter.limit, nextCursor },
  };
}

export async function report(query = new URLSearchParams()) {
  const filter = filters(query);
  const args = [
    daysAllowed.get(filter.days),
    filter.project,
    filter.target,
    filter.after?.startedAt ?? null,
    filter.after?.runId ?? null,
    filter.limit,
  ];
  const scopeArgs = args.slice(0, 3);
  const { transaction } = await import('./db.mjs');
  return transaction(async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const datasets = [
      await get(
        db,
        `${scoped} SELECT COUNT(*)::int runs,
        COALESCE(SUM(total),0)::int checks,
        COALESCE(SUM(passed),0)::int passed,
        COALESCE(SUM(failed),0)::int failed,
        COALESCE(SUM(skipped),0)::int skipped,
        COALESCE(SUM(flaky),0)::int flaky,
        COALESCE(SUM(duration_ms),0)::float duration_ms,MAX(started_at) latest_at,
        (SELECT COUNT(*)::int FROM attempts a JOIN tests t ON t.id=a.test_id JOIN scope first_scope ON first_scope.id=t.run_id WHERE a.attempt=1 AND t.status<>'skipped' AND ((a.status='passed' AND t.expected_status<>'failed') OR (a.status='failed' AND t.expected_status='failed'))) first_passed,
        (SELECT COUNT(*)::int FROM attempts a JOIN tests t ON t.id=a.test_id JOIN scope first_scope ON first_scope.id=t.run_id WHERE a.attempt=1 AND t.status<>'skipped') first_scored
        FROM scope`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped} SELECT left(started_at,10) "day",COUNT(*)::int runs,
        SUM(total)::int checks,
        SUM(passed)::int passed,
        SUM(failed)::int failed,
        SUM(flaky)::int flaky,
        SUM(skipped)::int skipped,
        ROUND(100.0*SUM(passed)/NULLIF(SUM(passed)+SUM(failed),0),1) pass_rate
        FROM scope
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 90`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped} SELECT COALESCE(NULLIF(t.project,''),'unassigned') lane,COUNT(*)::int checks,COUNT(DISTINCT t.run_id)::int runs,
        SUM(CASE WHEN COALESCE(t.outcome IN ('passed','expected_failure'),t.status='passed') THEN 1 ELSE 0 END)::int passed,
        SUM(CASE WHEN COALESCE(t.outcome IN ('unexpected_failure','unexpected_pass'),t.status IN ${FAILED}) THEN 1 ELSE 0 END)::int failed,
        SUM(CASE WHEN t.status='skipped' THEN 1 ELSE 0 END)::int skipped,
        SUM(CASE WHEN t.retries>0 THEN 1 ELSE 0 END)::int retried,
        ROUND(100.0*SUM(CASE WHEN COALESCE(t.outcome IN ('passed','expected_failure'),t.status='passed') THEN 1 ELSE 0 END)/NULLIF(SUM(CASE WHEN COALESCE(t.outcome IN ('passed','expected_failure'),t.status='passed') OR COALESCE(t.outcome IN ('unexpected_failure','unexpected_pass'),t.status IN ${FAILED}) THEN 1 ELSE 0 END),0),1) pass_rate
        FROM tests t
        JOIN scope s ON s.id=t.run_id
        GROUP BY 1
        ORDER BY failed DESC,checks DESC
        LIMIT 40`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped} SELECT s.project suite,s.target application,t.test_key "testKey",MIN(t.title) title,t.file,
        COALESCE(NULLIF(t.project,''),'unassigned') project,COUNT(*)::int occurrences,
        SUM(CASE WHEN COALESCE(t.outcome IN ('unexpected_failure','unexpected_pass'),t.status IN ${FAILED}) THEN 1 ELSE 0 END)::int failures,MAX(s.started_at) latest_at,
        (array_agg(s.id
        ORDER BY CASE WHEN COALESCE(t.outcome IN ('unexpected_failure','unexpected_pass'),t.status IN ${FAILED}) THEN 0 ELSE 1 END,s.started_at DESC))[1] "runId",
        (array_agg(s.target
        ORDER BY s.started_at DESC))[1] target,
        (array_agg(t.error_message
        ORDER BY s.started_at DESC) FILTER(WHERE t.error_message IS NOT NULL))[1] error
        FROM tests t
        JOIN scope s ON s.id=t.run_id
        GROUP BY s.project,s.target,t.test_key,t.file,
        COALESCE(NULLIF(t.project,''),'unassigned')
        HAVING SUM(CASE WHEN COALESCE(t.outcome IN ('unexpected_failure','unexpected_pass'),t.status IN ${FAILED}) THEN 1 ELSE 0 END)>0
        ORDER BY failures DESC,latest_at DESC
        LIMIT 20`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped} SELECT s.project suite,s.target application,t.test_key "testKey",MIN(t.title) title,t.file,
        COALESCE(NULLIF(t.project,''),'unassigned') project,
        ROUND(AVG(t.duration_ms))::int avg_ms,MAX(t.duration_ms)::int max_ms,COUNT(*)::int samples,
        (array_agg(t.run_id
        ORDER BY t.duration_ms DESC))[1] "runId"
        FROM tests t
        JOIN scope s ON s.id=t.run_id
        WHERE t.status<>'skipped'
        GROUP BY s.project,s.target,t.test_key,t.file,
        COALESCE(NULLIF(t.project,''),'unassigned')
        ORDER BY avg_ms DESC,max_ms DESC
        LIMIT 20`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped}, outcomes AS (
      SELECT s.project suite,s.target,s.started_at,t.test_key,t.file,t.project,t.run_id,bool_or(t.flaky) flaky
      FROM tests t JOIN scope s ON s.id=t.run_id WHERE t.status<>'skipped'
      GROUP BY s.project,s.target,s.started_at,t.test_key,t.file,t.project,t.run_id)
      SELECT test_key "testKey",file,project,suite,target,COUNT(*)::int runs,
      COUNT(*) FILTER(WHERE flaky)::int flaky_runs,
      ROUND(100.0*COUNT(*) FILTER(WHERE flaky)/COUNT(*),1) flake_rate,
      (array_agg(run_id ORDER BY started_at DESC) FILTER(WHERE flaky))[1] "runId"
      FROM outcomes GROUP BY suite,target,test_key,file,project
      HAVING bool_or(flaky) ORDER BY flake_rate DESC,runs DESC LIMIT 20`,
        scopeArgs,
      ),
      await get(
        db,
        `${scoped} SELECT id "runId",project,started_at "startedAt",duration_ms "durationMs",status,total,passed,failed,flaky,skipped,source,metadata,campaign_id "campaignId",campaign_name "campaignName",target,campaign_mode mode,profiles FROM scope WHERE ($4::text IS NULL OR (started_at,id)<($4,$5)) ORDER BY started_at DESC,id DESC LIMIT $6`,
        args,
      ),
      await get(
        db,
        `SELECT id::text "campaignId",state->>'name' name,state->>'target' target,state->>'status' status,state->>'round' round,state->>'limit' "limit",state->>'error' error,updated_at "updatedAt"
        FROM campaigns
        WHERE state->>'status' IN ('waiting','auth_required','testing','reporting','error','failed','exhausted') AND ( $1::text IS NULL OR state->>'name'=$1) AND ($2::text IS NULL OR state->>'target'=$2)
        ORDER BY updated_at DESC
        LIMIT 40`,
        args.slice(1, 3),
      ),

      await get(
        db,
        `${scoped}, observations AS (
      SELECT COALESCE(t.case_id,t.test_key) case_id,t.test_key,t.file,min(t.title) title,t.run_id,s.started_at,s.project,s.source,s.target,s.campaign_id,t.project AS lane,
      CASE WHEN bool_or(COALESCE(t.outcome,CASE WHEN t.status IN ${FAILED} THEN 'unexpected_failure' WHEN t.status='skipped' THEN 'skipped' ELSE 'passed' END) IN ('unexpected_failure','unexpected_pass')) THEN 'failed'
           WHEN bool_or(COALESCE(t.outcome,CASE WHEN t.status IN ${FAILED} THEN 'unexpected_failure' WHEN t.status='skipped' THEN 'skipped' ELSE 'passed' END) IN ('passed','expected_failure')) THEN 'passed' ELSE 'skipped' END status
      FROM tests t JOIN scope s ON s.id=t.run_id
      GROUP BY COALESCE(t.case_id,t.test_key),t.test_key,t.file,t.run_id,s.started_at,s.project,s.source,s.target,s.campaign_id,t.project
    ), ordered AS (
      SELECT *,lag(status) OVER w prior_status,lag(run_id) OVER w prior_run
      FROM observations WINDOW w AS (
        PARTITION BY campaign_id,project,source,file,lane,case_id ORDER BY started_at,run_id)
    ), changes AS (
      SELECT test_key "testKey",title,run_id "runId",prior_run "priorRunId",target,project,
        campaign_id "campaignId",started_at,
        CASE WHEN status='failed' AND prior_status='passed' THEN 'new_failure'
             WHEN status='passed' AND prior_status='failed' THEN 'fixed'
             WHEN status='failed' AND prior_status='failed' THEN 'persistent_failure' END kind
      FROM ordered WHERE prior_status IN ('passed','failed') AND status<>'skipped'
    ) SELECT * FROM changes ORDER BY (kind IS NULL),started_at DESC,"runId" DESC LIMIT 30`,
        scopeArgs,
      ),
      await get(db, `SELECT project FROM runs UNION SELECT state->>'name' FROM campaigns ORDER BY 1`, []),
      await get(db, `SELECT DISTINCT state->>'target' target FROM campaigns ORDER BY 1`, []),
      args[0]
        ? await get(
            db,
            `${scopeFor(true)}
        SELECT COUNT(*)::int runs, SUM(passed+failed)::int scored,
        ROUND(100.0*SUM(passed)/NULLIF(SUM(passed+failed),0),1)::float pass_rate
        FROM scope HAVING COUNT(*)>0`,
            scopeArgs,
          )
        : [],
      await get(
        db,
        `${scoped}, campaign_times AS (
        SELECT campaign_id,
          MIN(started_at::timestamptz) FILTER (WHERE failed>0) first_failure,
          MAX(started_at::timestamptz+duration_ms*interval '1 millisecond') FILTER (WHERE status='passed' AND failed=0 AND passed>0) recovered,
          COUNT(DISTINCT COALESCE('round-' || campaign_round, 'run-' || id::text)) FILTER(WHERE failed>0) failed_rounds
        FROM scope WHERE campaign_id IS NOT NULL GROUP BY campaign_id
      )
      SELECT COUNT(*)::int affected,
        COUNT(*) FILTER(WHERE recovered>=first_failure)::int recovered,
        COUNT(*) FILTER(WHERE failed_rounds>1)::int repeated,
        ROUND(AVG(extract(epoch FROM recovered-first_failure)) FILTER(WHERE recovered>=first_failure))::float mean_seconds
      FROM campaign_times WHERE first_failure IS NOT NULL`,
        scopeArgs,
      ),
    ];
    return formatReport(filter, datasets);
  });
}
