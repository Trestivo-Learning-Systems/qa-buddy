import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Keep pipeline artifacts free of test inputs, screenshots and tracker messages.
export function gate(item, { campaign, build, environment, round, commit }) {
  const last = item.results?.at(-1);
  const release = last?.release;
  const provenance = release?.provenance;
  const problems = [];
  if (!campaign || item.id !== campaign || !Number.isSafeInteger(round) || round < 1 ||
      item.round !== round || last?.round !== round) problems.push('Campaign or round mismatch');
  if (!build || !environment || !provenance?.verified || !item.release?.verified ||
      [provenance, item.release].some(p => p.build !== build || p.environment !== environment ||
        (commit && p.commit !== commit))) problems.push('Build provenance mismatch');
  if (item.status !== 'passed' || release?.state !== 'ready' || release?.underlying !== 'ready')
    problems.push('Campaign has no clean ready decision');
  if (!Number.isSafeInteger(last?.passed) || last.passed < 1 || last.failed !== 0 || last.skipped !== 0 || last.total !== last.passed ||
      !release?.coverage?.some(c => c.required) ||
      release.coverage.some(c => c.required && (!Number.isSafeInteger(c.planned) || c.planned < 1 || c.completed !== c.planned || c.missing !== 0)) ||
      release.coverage.reduce((n,c) => n + (c.required ? c.planned : 0), 0) !== last.total)
    problems.push('Missing, skipped or failed checks');
  if (item.fixture === 'managed' &&
      (item.fixtureReceipt?.round !== round || item.fixtureReceipt?.cleaned !== true))
    problems.push('Fixture cleanup unconfirmed');
  return { campaign, round, build, environment, commit, ready: !problems.length, problems };
}

async function load(env, expected) {
  if (env.QA_CAMPAIGN_FILE) return JSON.parse(await readFile(env.QA_CAMPAIGN_FILE, 'utf8'));
  const origin = new URL(env.PACK_API_URL);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      !(origin.protocol === 'https:' || (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) ||
      !env.QA_VIEWER || !env.QA_VIEWER_TOKEN) throw Error('Use a trusted HTTPS API origin and team viewer credentials.');
  const auth = Buffer.from(env.QA_VIEWER + ':' + env.QA_VIEWER_TOKEN).toString('base64');
  const until = Date.now() + 120000;
  while (true) {
    const response = await fetch(new URL('/api/campaigns/' + expected.campaign, origin), {
      headers: { authorization: 'Basic ' + auth }, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error('Campaign lookup failed with HTTP ' + response.status);
    const item = await response.json();
    if (!['testing','reporting'].includes(item.status) || Date.now() >= until) return item;
    await delay(2000);
  }
}

async function main(env) {
  const expected = { campaign: env.QA_CAMPAIGN, round: Number(env.QA_ROUND), build: env.QA_BUILD,
    environment: env.QA_ENVIRONMENT, commit: env.QA_COMMIT || undefined };
  if (!/^[a-f0-9-]{36}$/.test(expected.campaign) || !expected.build || !expected.environment ||
      !Number.isSafeInteger(expected.round) || expected.round < 1)
    throw Error('Set QA_CAMPAIGN, QA_ROUND, QA_BUILD and QA_ENVIRONMENT.');
  const result = gate(await load(env, expected), expected);
  const xml = '<testsuite name="QA Buddy release" tests="1" failures="' + Number(!result.ready) +
    '"><testcase name="Verified release evidence">' +
    (result.ready ? '' : '<failure>' + result.problems.join('. ') + '</failure>') +
    '</testcase></testsuite>\n';
  if (env.QA_JUNIT) await writeFile(env.QA_JUNIT, xml, { flag: 'wx' });
  console.log(JSON.stringify(result));
  if (!result.ready) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.env).catch(error => {
    console.error('Release check unavailable.', error instanceof SyntaxError ? 'Invalid campaign JSON.' : error.message);
    process.exitCode = 2;
  });
