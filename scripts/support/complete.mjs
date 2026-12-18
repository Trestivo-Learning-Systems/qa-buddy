// Link an operator-reviewed report to an already published QA Buddy build.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { endpoint } from './worker.mjs';

const [id, version] = process.argv.slice(2);
if (!/^[a-f0-9-]{36}$/.test(id) || !/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version))
  throw Error('Provide an issue UUID and version.');
const env = process.env;
const record = JSON.parse(await readFile(join(env.QA_BUDDY_SUPPORT_INBOX, id + '.json'), 'utf8'));
if (record.id !== id) throw Error('Unknown report.');
const tag = 'v' + version;
const repository = 'Trestivo-Learning-Systems/qa-buddy';
const release = JSON.parse(
  execFileSync('gh', ['release', 'view', tag, '--repo', repository, '--json', 'url,isDraft,assets'], {
    encoding: 'utf8',
  }),
);
if (
  release.isDraft ||
  release.url !== 'https://github.com/' + repository + '/releases/tag/' + tag ||
  !release.assets.some(
    (a) => /^qa-buddy-[a-f0-9]{40}\.zip$/.test(a.name) && /^sha256:[a-f0-9]{64}$/.test(a.digest),
  )
)
  throw Error('A published QA Buddy release with checked source is required.');
const response = await fetch(new URL('complete', endpoint(env.QA_BUDDY_SUPPORT_URL)), {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(15000),
  headers: { authorization: 'Bearer ' + env.QA_BUDDY_REVIEW_TOKEN, 'content-type': 'application/json' },
  body: JSON.stringify({ id, status: 'ready', release: { version, url: release.url } }),
});
if (!response.ok) throw Error('Review completion failed: ' + response.status);
console.log('Release available for the submitting device.');
