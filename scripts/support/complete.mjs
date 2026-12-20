// Link a manual review to an already published QA Buddy build.  --stage keeps
// the relay untouched.  The listener submits the private receipt with its next
// normal claim for the report.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { endpoint } from './worker.mjs';
import { reconcileManualResult, stageManualResult, recordDelivery } from './coordination.mjs';

const repository = 'Trestivo-Learning-Systems/qa-buddy';
const validId = (id) => /^[a-f0-9-]{36}$/.test(id || '');
const validVersion = (version) => /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version || '');

function gh(args, run = execFileSync) {
  return JSON.parse(run('gh', args, { encoding: 'utf8' }));
}

export function checkedRelease(id, version, run = execFileSync, requireTrailer = true) {
  if (!validId(id) || !validVersion(version)) throw Error('Provide an issue UUID and version.');
  const tag = 'v' + version;
  const release = gh(
    ['release', 'view', tag, '--repo', repository, '--json', 'url,isDraft,assets,targetCommitish'],
    run,
  );
  const commit = release.targetCommitish;
  const archive = 'qa-buddy-' + commit + '.zip';
  if (
    release.isDraft ||
    !/^[a-f0-9]{40}$/i.test(commit || '') ||
    release.url !== 'https://github.com/' + repository + '/releases/tag/' + tag ||
    !release.assets?.some(
      (asset) => asset.name === archive && /^sha256:[a-f0-9]{64}$/.test(asset.digest || ''),
    )
  )
    throw Error('A published QA Buddy release with checked source is required.');
  const reference = gh(['api', 'repos/' + repository + '/git/ref/tags/' + tag], run);
  if (reference?.object?.type !== 'commit' || reference.object.sha !== commit)
    throw Error('The release tag does not point to its published commit.');
  if (requireTrailer) {
    const revision = gh(['api', 'repos/' + repository + '/git/commits/' + commit], run);
    if (!new RegExp('(?:^|\\n)QA-Buddy-Issue: ' + id + '\\s*$', 'm').test(revision.message || ''))
      throw Error('The published commit is not authorized for this issue.');
  }
  return { version, url: release.url, commit };
}

export async function complete({
  id,
  version,
  stage = false,
  env = process.env,
  run = execFileSync,
  fetcher = fetch,
}) {
  if (!validId(id) || !validVersion(version)) throw Error('Provide an issue UUID and version.');
  if (!env.QA_BUDDY_SUPPORT_INBOX) throw Error('QA_BUDDY_SUPPORT_INBOX is required.');
  const report = JSON.parse(await readFile(join(env.QA_BUDDY_SUPPORT_INBOX, id + '.json'), 'utf8'));
  if (report.id !== id) throw Error('Unknown report.');
  const release = checkedRelease(id, version, run, stage);
  const result = { status: 'ready', release: { version, url: release.url } };
  if (stage) return stageManualResult({ report, inbox: env.QA_BUDDY_SUPPORT_INBOX, result });

  const response = await fetcher(new URL('complete', endpoint(env.QA_BUDDY_SUPPORT_URL)), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + env.QA_BUDDY_REVIEW_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ id, status: 'ready', release: result.release }),
  });
  if (!response.ok) throw Error('Review completion failed: ' + response.status);
  await reconcileManualResult({ report, inbox: env.QA_BUDDY_SUPPORT_INBOX, result });
  await recordDelivery(env.QA_BUDDY_SUPPORT_INBOX, id, result.status, result.release);
  return { completed: true };
}

export async function main(argv = process.argv.slice(2), dependencies) {
  const [id, version, option] = argv;
  if (option && option !== '--stage') throw Error('Use --stage only for a checkpointed report.');
  const result = await complete({ id, version, stage: option === '--stage', ...dependencies });
  console.log(
    result.completed
      ? 'Release available for the submitting device.'
      : 'Release staged for the next listener claim.',
  );
  return result;
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href))
  main().catch((error) => {
    console.error('Issue completion failed.', error.message);
    process.exitCode = 2;
  });
