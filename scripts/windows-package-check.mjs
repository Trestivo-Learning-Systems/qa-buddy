import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { archiveName, windowsDownload } from '../apps/api/runner-download.mjs';

assert(await windowsDownload(null, false), 'Build a verified archive with npm run package:windows first.');
const root = await mkdtemp(join(tmpdir(), 'qa-buddy-portable-'));
let runner;
try {
  const reader = new ZipReader(
    new Uint8ArrayReader(await readFile(join('artifacts/downloads', archiveName))),
  );
  const entries = await reader.getEntries();
  for (const entry of entries) {
    const name = entry.filename;
    assert.match(
      name,
      /^(?:signin\/(?:chromium|firefox)\/(?:manifest\.json|background\.js|picker\.js|popup\.html|popup\.js)|node\.exe|QABuddy\.DesktopAgent\.exe|LICENSE|README\.txt|Start Runner\.cmd|Open Dashboard\.cmd|launcher\.mjs|licenses\/[\w.-]+|apps\/api\/http\.mjs|apps\/runner\/(?:server|outbound|dashboard-client|team-client|catalog|engine|steps|step-syntax|auth|visual|video|healing|decisions)\.mjs|node_modules\/pngjs\/(?:LICENSE|package.json|lib\/[\w-]+\.js))$/,
    );
    assert(!name.includes('..'));
    const data = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
    if (name.endsWith('.exe')) assert.equal(Buffer.from(data.subarray(0, 2)).toString(), 'MZ');
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
  }
  await reader.close();
  for (const name of [
    'node.exe',
    'QABuddy.DesktopAgent.exe',
    'Start Runner.cmd',
    'Open Dashboard.cmd',
    'apps/runner/dashboard-client.mjs',
    'apps/runner/team-client.mjs',
    'apps/runner/outbound.mjs',
    'apps/runner/video.mjs',
    'launcher.mjs',
    'README.txt',
  ])
    assert(entries.some((e) => e.filename === name));
  for (const browser of ['chromium', 'firefox']) {
    const dir = join(root, 'signin', browser);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ['storage']);
    assert.deepEqual(manifest.content_scripts[0].matches, [
      'https://login.microsoftonline.com/*/oauth2/v2.0/authorize*',
      'https://*.ciamlogin.com/*/oauth2/v2.0/authorize*',
    ]);
    assert.equal(manifest.background.service_worker || manifest.background.scripts[0], 'background.js');
    for (const name of ['background.js', 'picker.js', 'popup.html', 'popup.js'])
      assert.deepEqual(await readFile(join(dir, name)), await readFile(join('infra/windows/signin', name)));
  }
  const token = randomBytes(32).toString('hex');
  const pairCode = randomBytes(16).toString('hex').toUpperCase();
  const catalog = join(root, 'test.json');
  await writeFile(
    catalog,
    JSON.stringify([{ id: 'test', kind: 'windows', path: join(root, 'fixture.exe') }]),
  );
  runner = spawn(
    process.platform === 'win32' ? join(root, 'node.exe') : process.execPath,
    ['apps/runner/server.mjs'],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        PACK_APPS_FILE: catalog,
        PACK_RUNNER_TOKEN: token,
        PACK_RUNNER_PAIR_CODE: pairCode,
        PACK_RUNNER_PORT: '0',
      },
    },
  );
  const [line] = await once(runner.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const port = String(line).match(/port (\d+)/)[1];
  const pair = (id) =>
    fetch('http://127.0.0.1:' + port + '/pair', {
      method: 'POST',
      headers: { 'x-qa-app-id': id, 'x-qa-app-kind': 'windows', 'x-qa-pair-code': pairCode },
    });
  assert.equal((await pair('unlisted')).status, 401);
  assert.equal((await (await pair('test')).json()).token, token);
  assert.equal((await pair('test')).status, 401);
  const status = await fetch('http://127.0.0.1:' + port + '/status', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'x-qa-app-id': 'test' },
  });
  assert.match((await status.json()).issues[0], /application is missing/);
  const post = (secret) =>
    fetch('http://127.0.0.1:' + port + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret },
      body: JSON.stringify({ op: 'open', kind: 'windows', id: 'unlisted', execution: 'visible' }),
    });
  assert.equal((await post('invalid')).status, 401);
  const denied = await post(token);
  assert.equal(denied.status, 400);
  assert.match((await denied.json()).error, /not configured/);
  console.log('Verified archive contents, isolated startup, authentication and application restrictions.');
} finally {
  if (runner && runner.exitCode === null && runner.signalCode === null && runner.pid) {
    const closed = once(runner, 'close');
    runner.kill();
    await closed;
  }
  await rm(root, { recursive: true, force: true });
}
