import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const readJSON = async (path) => JSON.parse(await readFile(path, 'utf8'));
export function combine(entries, { build, commit, total, environment = 'ci', project = 'Web CI' }) {
  assert(
    build && commit && Number.isInteger(total) && total > 0,
    'Supply the build, revision and number of shards.',
  );
  assert.equal(entries.length, total, 'Missing or extra shard reports');
  const suites = [],
    seen = new Set(),
    ids = new Set();
  let first = Infinity,
    last = 0;
  for (const { manifest: m, report: r } of entries) {
    assert(m.build === build && m.commit === commit && m.total === total, 'Mixed builds or shard totals');
    assert(
      Number.isInteger(m.index) && m.index >= 1 && m.index <= total && !ids.has(m.index),
      'Duplicate or invalid shard',
    );
    ids.add(m.index);
    assert.equal(m.hash, digest(JSON.stringify(r)), 'Changed shard contents');
    assert(
      r.config.shard.current === m.index && r.config.shard.total === total,
      'Unexpected Playwright shard',
    );
    assert(!r.errors?.length, 'Shard has runner errors. Inspect the original report.');
    const visit = (s) => {
      for (const spec of s.specs || [])
        for (const test of spec.tests || []) {
          assert(test.results?.length, 'Unreported check');
          const key = JSON.stringify([spec.id, test.projectId]);
          assert(!seen.has(key), 'Duplicate check in the shard set');
          seen.add(key);
        }
      for (const child of s.suites || []) visit(child);
    };
    r.suites.forEach(visit);
    suites.push(...r.suites);
    const start = Date.parse(r.stats.startTime);
    first = Math.min(first, start);
    last = Math.max(last, start + r.stats.duration);
  }
  assert(seen.size && Number.isFinite(last - first), 'Empty or invalid shard set');
  return {
    runId: 'ci-' + digest(JSON.stringify([project, environment, build, commit])).slice(0, 24),
    metadata: { build, commit, environment },
    project,
    suites,
    stats: { startTime: new Date(first).toISOString(), duration: Math.round(last - first) },
    expectedChecks: seen.size,
  };
}
async function main() {
  const [mode, dir = 'ci-reports', index, total] = process.argv.slice(2);
  const {
    GITHUB_SHA: commit,
    GITHUB_RUN_ID: id,
    GITHUB_RUN_ATTEMPT: attempt,
    PACK_API_URL: api,
  } = process.env;
  assert(commit && id && attempt, 'CI run identity is required.');
  const build = id + '.' + attempt;
  if (mode === 'save') {
    const report = await readJSON('test-results/results.json');
    const manifest = {
      index: Number(index),
      total: Number(total),
      commit,
      build,
      hash: digest(JSON.stringify(report)),
    };
    await mkdir(dir, { recursive: true });
    return writeFile(join(dir, 'shard-' + index + '.json'), JSON.stringify({ manifest, report }));
  }
  assert.equal(mode, 'publish');
  const files = (await readdir(dir)).filter((f) => /^shard-\d+\.json$/.test(f)).sort();
  const payload = combine(await Promise.all(files.map((f) => readJSON(join(dir, f)))), {
    commit,
    build,
    total: Number(index),
    project: process.env.PACK_PROJECT || process.env.GITHUB_REPOSITORY,
  });
  const url = new URL(api || 'http://127.0.0.1:4174');
  assert(['127.0.0.1', 'localhost'].includes(url.hostname), 'Use the local results API on the merge runner.');
  const res = await fetch(new URL('/api/runs', url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(process.env.PACK_REPORTER_USER && process.env.PACK_REPORTER_TOKEN
        ? {
            authorization:
              'Basic ' +
              Buffer.from(process.env.PACK_REPORTER_USER + ':' + process.env.PACK_REPORTER_TOKEN).toString('base64'),
          }
        : {}),
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  assert(res.ok, 'Results API rejected merged evidence with HTTP ' + res.status);
  const receipt = await res.json();
  assert(
    receipt.runId === payload.runId && receipt.total === payload.expectedChecks,
    'Missing or mismatched receipt',
  );
  const summary =
    'Build ' +
    build +
    ' · ' +
    commit +
    ' · ' +
    receipt.runId +
    ' · ' +
    receipt.passed +
    ' passed · ' +
    receipt.failed +
    ' failed · ' +
    receipt.skipped +
    ' skipped';
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(process.env.GITHUB_STEP_SUMMARY, summary + '\n', { flag: 'a' });
  if (receipt.failed || !receipt.passed) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
