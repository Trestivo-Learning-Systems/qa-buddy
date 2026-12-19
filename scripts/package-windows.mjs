// Build from an explicit file list. Never copy a checkout, .env, runner catalog or artifacts tree.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ZipReader, ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { archiveName } from '../apps/api/runner-download.mjs';

const nodeVersion = '22.24.0';
// nodejs.org/dist/v22.24.0/SHASUMS256.txt, node-v22.24.0-win-x64.zip
const nodeHash = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const out = 'artifacts/downloads';
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(out, '.build-'));
try {
  for (const name of ['Program.cs', 'OwnedDesktop.cs', 'FormsState.cs', 'IdentityCheck.cs', 'DateReceipt.cs', 'QABuddy.DesktopAgent.csproj'])
    await copyFile(join('infra/windows/agent', name), join(dir, name));
  execFileSync(
    'dotnet',
    [
      'publish',
      join(dir, 'QABuddy.DesktopAgent.csproj'),
      '-c',
      'Release',
      '-r',
      'win-x64',
      '--self-contained',
      'true',
      '-p:EnableWindowsTargeting=true',
      '-p:PortableRunner=true',
      '-p:PublishSingleFile=true',
      '-p:IncludeNativeLibrariesForSelfExtract=true',
      '-p:DebugType=None',
      '-o',
      join(dir, 'out'),
    ],
    { stdio: 'inherit' },
  );

  const prefix = 'node-v' + nodeVersion + '-win-x64';
  const response = await fetch('https://nodejs.org/dist/v' + nodeVersion + '/' + prefix + '.zip', {
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw Error('Node runtime download failed: HTTP ' + response.status);
  const runtime = new Uint8Array(await response.arrayBuffer());
  if (digest(runtime) !== nodeHash) throw Error('Windows Node.js checksum mismatch.');

  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  async function add(name, data) {
    if (name.endsWith('.exe')) {
      const pe = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (pe.readUInt16LE(0) !== 0x5a4d || pe.readUInt16LE(pe.readUInt32LE(60) + 4) !== 0x8664)
        throw Error('Expected x64 Windows binary: ' + name);
    }
    await zip.add(name, new Uint8ArrayReader(data));
  }
  async function include(path, name = path) {
    if (!(await lstat(path)).isFile()) throw Error('Expected a regular file: ' + path);
    await add(name, await readFile(path));
  }
  const nodeZip = new ZipReader(new Uint8ArrayReader(runtime));
  const entries = await nodeZip.getEntries();
  for (const name of ['node.exe', 'LICENSE']) {
    const entry = entries.find((item) => item.filename === prefix + '/' + name);
    await add(name === 'LICENSE' ? 'licenses/Node.txt' : name, await entry.getData(new Uint8ArrayWriter()));
  }
  await nodeZip.close();
  await include(join(dir, 'out', 'QABuddy.DesktopAgent.exe'), 'QABuddy.DesktopAgent.exe');
  const assets = JSON.parse(await readFile(join(dir, 'obj/project.assets.json'), 'utf8'));
  const nuget = Object.keys(assets.packageFolders)[0];
  for (const [key, info] of Object.entries(assets.libraries)) {
    if (/^(FlaUI\.|Interop\.UIAutomationClient\/)/.test(key))
      await include(join(nuget, info.path, 'LICENSE.txt'), 'licenses/' + key.split('/')[0] + '.txt');
  }
  const [framework] = Object.keys(assets.project.frameworks);
  const deps = JSON.parse(
    await readFile(
      join(dir, 'obj', 'Release', framework, 'win-x64', 'QABuddy.DesktopAgent.deps.json'),
      'utf8',
    ),
  );
  for (const [pack, names] of [
    ['Microsoft.NETCore.App', ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT']],
    ['Microsoft.WindowsDesktop.App', ['LICENSE']],
  ]) {
    const id = pack + '.Runtime.win-x64';
    const library = Object.keys(deps.libraries).find((name) => name.startsWith('runtimepack.' + id + '/'));
    if (!library) throw Error('Missing runtime notices for ' + id);
    const version = library.split('/')[1];
    for (const name of names)
      await include(join(nuget, id.toLowerCase(), version, name), 'licenses/' + pack + '-' + name);
  }
  await include('LICENSE');
  await include('apps/api/http.mjs');
  for (const name of [
    'server',
    'outbound',
    'team-client',
    'dashboard-client',
    'catalog',
    'engine',
    'steps',
    'step-syntax',
    'auth',
    'decisions',
    'healing',
    'visual',
    'video',
  ])
    await include('apps/runner/' + name + '.mjs');
  const extension = JSON.parse(await readFile('infra/windows/signin/manifest.json', 'utf8'));
  for (const browser of ['chromium', 'firefox']) {
    const base = 'signin/' + browser + '/';
    const manifest =
      browser === 'chromium'
        ? extension
        : {
            ...extension,
            background: { scripts: ['background.js'] },
            browser_specific_settings: {
              gecko: {
                id: 'windows-signin@qa-buddy.trestivo.com',
                strict_min_version: '140.0',
                data_collection_permissions: { required: ['none'] },
              },
            },
          };
    await add(base + 'manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    for (const name of ['background.js', 'picker.js', 'popup.html', 'popup.js'])
      await include('infra/windows/signin/' + name, base + name);
  }
  for (const name of ['README.txt', 'launcher.mjs']) await include('infra/windows/portable/' + name, name);
  for (const name of ['Start Runner.cmd', 'Open Dashboard.cmd']) {
    const cmd = await readFile('infra/windows/portable/' + name, 'utf8');
    await add(name, Buffer.from(cmd.replace(/\r?\n/g, '\r\n')));
  }
  for (const name of ['LICENSE', 'package.json']) await include('node_modules/pngjs/' + name);
  for (const name of [
    'bitmapper',
    'bitpacker',
    'chunkstream',
    'constants',
    'crc',
    'filter-pack',
    'filter-parse-async',
    'filter-parse-sync',
    'filter-parse',
    'format-normaliser',
    'interlace',
    'packer-async',
    'packer-sync',
    'packer',
    'paeth-predictor',
    'parser-async',
    'parser-sync',
    'parser',
    'png-sync',
    'png',
    'sync-inflate',
    'sync-reader',
  ])
    await include('node_modules/pngjs/lib/' + name + '.js');

  const bytes = await zip.close();
  const sha = digest(bytes);
  await writeFile(join(dir, archiveName), bytes);
  await writeFile(join(dir, archiveName + '.sha256'), sha + '\n');
  for (const name of [archiveName, archiveName + '.sha256']) await rename(join(dir, name), join(out, name));
  console.log(join(out, archiveName), bytes.length, 'bytes\nSHA-256', sha);
} finally {
  await rm(dir, { recursive: true, force: true });
}
