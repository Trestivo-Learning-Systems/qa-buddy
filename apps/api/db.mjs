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
  source      TEXT NOT NULL DEFAULT 'playwright-json'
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
`);
