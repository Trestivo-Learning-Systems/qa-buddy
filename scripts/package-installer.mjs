// Package an independently checked QA Buddy source archive. Never bundle the working directory.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { stageUpdate } from './stage-update.mjs';

const [platform, archive, checksum, ...options] = process.argv.slice(2);
if (
  !['macos', 'windows'].includes(platform) ||
  !archive ||
  !checksum ||
  options.some((option) => !['--with-runners', '--sign'].includes(option))
)
  throw Error('Use npm run package:installer -- windows|macos SOURCE.zip SHA256 [--with-runners] [--sign]');
const signing = options.includes('--sign');
const env = process.env;
const mac = platform === 'macos';
if (mac && (process.platform !== 'darwin' || process.arch !== 'arm64'))
  throw Error('Build on Apple silicon macOS.');
if (signing && mac && !env.QA_BUDDY_MAC_SIGN_IDENTITY?.startsWith('Developer ID Application: '))
  throw Error('Provide QA_BUDDY_MAC_SIGN_IDENTITY for Developer ID signing.');
if (
  signing &&
  !mac &&
  (process.platform !== 'win32' ||
    !/^[0-9A-F]{40}$/i.test(env.QA_BUDDY_WINDOWS_THUMBPRINT || '') ||
    !env.QA_BUDDY_TIMESTAMP_URL?.startsWith('https://'))
)
  throw Error(
    'Windows signing requires the Windows SDK, a certificate thumbprint and an HTTPS timestamp service.',
  );
const digest = (data) => createHash('sha256').update(data).digest('hex');
const output = resolve('artifacts/installers');
await mkdir(output, { recursive: true });
const build = await mkdtemp(join(tmpdir(), 'qa-buddy-build-'));
const run = (command, args) => execFileSync(command, args, { cwd: build, stdio: 'inherit' });

async function payload() {
  const current = join(build, 'empty');
  await mkdir(current, { mode: 0o700 });
  await writeFile(join(current, 'package.json'), '{}');
  const { target } = await stageUpdate({ archive, checksum, current });
  const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
  if (manifest.name !== 'jca-qa-buddy' || !/^[0-9]+\.[0-9]+\.[0-9]+[-.a-z0-9]*$/i.test(manifest.version))
    throw Error('Unexpected QA Buddy manifest.');
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  const add = (name, bytes, level = 6) => zip.add(name, new Uint8ArrayReader(bytes), { level });
  async function pack(folder, prefix = '') {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (name === 'UPDATE-READY.txt') continue;
      if (entry.isDirectory()) await pack(join(folder, entry.name), name + '/');
      else if (entry.isFile()) await add(name, await readFile(join(folder, entry.name)));
      else throw Error('Unexpected file in installer input.');
    }
  }
  await pack(target);
  if (options.includes('--with-runners')) {
    for (const runner of ['windows-x64', 'macos-arm64']) {
      const name = 'artifacts/downloads/qa-buddy-' + runner + '.zip';
      const data = await readFile(name);
      const hash = await readFile(name + '.sha256');
      if (digest(data) !== hash.toString().trim()) throw Error('Runner checksum mismatch for ' + name);
      await add(name, data, 0);
      await add(name + '.sha256', hash);
    }
  }
  const bytes = await zip.close();
  await writeFile(join(build, 'payload.zip'), bytes);
  return { version: manifest.version, hash: digest(bytes) };
}

async function windowsInstaller(hash, result) {
  for (const file of ['Setup.csproj', 'Setup.cs'])
    await copyFile('infra/installer/' + file, join(build, file));
  const setting = '-p:PayloadHash=' + hash.toUpperCase();
  // Exercise the same embedded ZIP and no-overwrite logic on the build host.
  run('dotnet', ['build', 'Setup.csproj', '-c', 'Release', setting]);
  run('dotnet', [join('bin', 'Release', 'net10.0', 'Setup.dll'), '--check']);
  run('dotnet', [
    'publish',
    'Setup.csproj',
    '-c',
    'Release',
    '-r',
    'win-x64',
    '--self-contained',
    'true',
    setting,
    '-p:PublishSingleFile=true',
    '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-o',
    'published',
  ]);
  const file = join(build, 'published', 'Setup.exe');
  if (signing) {
    run('signtool.exe', [
      'sign',
      '/sha1',
      env.QA_BUDDY_WINDOWS_THUMBPRINT,
      '/fd',
      'SHA256',
      '/tr',
      env.QA_BUDDY_TIMESTAMP_URL,
      '/td',
      'SHA256',
      file,
    ]);
    run('signtool.exe', ['verify', '/pa', file]);
  }
  if (process.platform === 'win32') run(file, ['--check']);
  await copyFile(file, result);
}

async function macInstaller(hash, result) {
  const app = 'QA Buddy Setup.app';
  const contents = join(build, app, 'Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(join(contents, 'Resources'));
  await rename(join(build, 'payload.zip'), join(contents, 'Resources', 'payload.zip'));
  await writeFile(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.jamescloudadvisory.qabuddy.setup</string>
<key>CFBundleName</key><string>QA Buddy Setup</string>
<key>CFBundleExecutable</key><string>Setup</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`,
  );
  const source = await readFile('infra/installer/Setup.swift', 'utf8');
  await writeFile(join(build, 'Setup.swift'), source.replace('PAYLOAD_SHA256', hash));
  const executable = join(contents, 'MacOS', 'Setup');
  run('swiftc', ['-O', 'Setup.swift', '-o', executable]);
  run('codesign', [
    '--force',
    '--sign',
    ...(signing ? [env.QA_BUDDY_MAC_SIGN_IDENTITY, '--options', 'runtime', '--timestamp'] : ['-']),
    app,
  ]);
  run('codesign', ['--verify', '--strict', app]);
  run(executable, ['--check']);
  run('ditto', ['-c', '-k', '--keepParent', app, result]);
}

try {
  const { hash, version } = await payload();
  const name =
    'qa-buddy-' +
    version +
    '-' +
    checksum.slice(0, 10) +
    '-' +
    (signing ? 'signed-' : 'test-') +
    (mac ? 'macos-arm64.zip' : 'windows-x64.exe');
  const built = join(build, name);
  await (mac ? macInstaller : windowsInstaller)(hash, built);
  const sum = digest(await readFile(built));
  await copyFile(built, join(output, name));
  await writeFile(join(output, name + '.sha256'), sum + '\n');
  console.log('Installer verified', join(output, name), sum);
} finally {
  await rm(build, { recursive: true, force: true });
}
