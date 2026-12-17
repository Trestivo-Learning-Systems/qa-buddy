import pg from 'pg';

if (!process.env.DATABASE_URL && !process.env.PACK_DB_PASSWORD)
  throw Error('Run npm run db:up for a new installation or configure your existing PostgreSQL credentials.');

export const db = new pg.Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: '127.0.0.1',
        port: 55475,
        user: 'pack',
        database: 'pack',
        password: process.env.PACK_DB_PASSWORD,
      },
);

export async function transaction(work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

await db.query(`
CREATE TABLE IF NOT EXISTS research_settings (
  target text PRIMARY KEY, settings jsonb NOT NULL, documents jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS workflow_reports (
  id uuid PRIMARY KEY, target text NOT NULL, name text NOT NULL, recorded_at timestamptz DEFAULT now(),
  state text NOT NULL, report jsonb NOT NULL, plan jsonb
);
CREATE INDEX IF NOT EXISTS workflow_lookup ON workflow_reports(target,name,recorded_at DESC);
CREATE TABLE IF NOT EXISTS learning_journals (
  target TEXT PRIMARY KEY, version BIGINT NOT NULL, journal JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS handbook_pages (
  target TEXT PRIMARY KEY, site TEXT NOT NULL, space TEXT NOT NULL, page TEXT, version INTEGER, auto_sync BOOLEAN NOT NULL DEFAULT false,
  fingerprint TEXT, last_error TEXT, updated_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS knowledge_events (
  id BIGSERIAL PRIMARY KEY, target TEXT NOT NULL, kind TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_target ON knowledge_events(target, id);
CREATE TABLE IF NOT EXISTS test_identities (
  scope TEXT PRIMARY KEY, identities JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS test_library (
  id BIGSERIAL PRIMARY KEY, target TEXT NOT NULL, name TEXT NOT NULL,
  revisions JSONB NOT NULL, UNIQUE (target, name)
);
CREATE TABLE IF NOT EXISTS web_sites (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, url TEXT UNIQUE NOT NULL, login_origins JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_factors (
  binding TEXT NOT NULL, profile TEXT NOT NULL, challenge TEXT NOT NULL,
  PRIMARY KEY(binding,profile)
);
CREATE TABLE IF NOT EXISTS auth_profiles (
  binding TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL, marker TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(binding,id)
);
CREATE TABLE IF NOT EXISTS auth_events (
  occurred_at TIMESTAMPTZ DEFAULT now(), target TEXT NOT NULL, profile TEXT NOT NULL,
  action TEXT NOT NULL, success BOOLEAN NOT NULL
);
CREATE TABLE IF NOT EXISTS campaigns (
  id UUID PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  project     TEXT NOT NULL DEFAULT 'default',
  started_at  TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,
  total       INTEGER NOT NULL DEFAULT 0,
  passed      INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  flaky       INTEGER NOT NULL DEFAULT 0,
  skipped     INTEGER NOT NULL DEFAULT 0,
  source      TEXT NOT NULL DEFAULT 'playwright-json',
  evidence_hash TEXT,
  metadata    JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS tests (
  id              SERIAL PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  test_key        TEXT NOT NULL,
  file            TEXT NOT NULL,
  title           TEXT NOT NULL,
  project         TEXT,
  status          TEXT NOT NULL,
  expected_status TEXT,
  duration_ms     INTEGER NOT NULL DEFAULT 0,
  retries         INTEGER NOT NULL DEFAULT 0,
  error_message   TEXT,
  error_stack     TEXT,
  location        TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_recent ON runs(project,source,started_at DESC);
CREATE INDEX IF NOT EXISTS idx_tests_run ON tests(run_id);
CREATE INDEX IF NOT EXISTS idx_tests_key ON tests(test_key);

CREATE TABLE IF NOT EXISTS attempts (
  id          SERIAL PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  test_key    TEXT NOT NULL,
  attempt     INTEGER NOT NULL,
  status      TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_attempts_key ON attempts(test_key);

CREATE TABLE IF NOT EXISTS artifacts (
  id           SERIAL PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  test_key     TEXT,
  name         TEXT NOT NULL,
  path         TEXT,
  content_type TEXT
);
ALTER TABLE tests ADD COLUMN IF NOT EXISTS steps JSONB NOT NULL DEFAULT '[]';
ALTER TABLE tests ADD COLUMN IF NOT EXISTS flaky BOOLEAN;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS case_id TEXT;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS outcome TEXT;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS quality JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS test_id INTEGER;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS error_message TEXT;
ALTER TABLE artifacts ADD COLUMN IF NOT EXISTS test_id INTEGER;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS evidence_hash TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_evidence_hash ON runs(evidence_hash) WHERE evidence_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tests_case_id ON tests(case_id);
CREATE INDEX IF NOT EXISTS idx_attempts_run ON attempts(run_id);
CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);
UPDATE tests t SET flaky=(status='passed' AND retries>0 AND EXISTS(
  SELECT FROM attempts a WHERE a.run_id=t.run_id AND a.test_key=t.test_key AND a.status IN ('failed','timedOut','interrupted')
)) WHERE flaky IS NULL;
UPDATE runs SET status='incomplete' WHERE passed=0 AND failed=0 AND status='passed';
`);
