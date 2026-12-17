// Build a portable macOS runner from an explicit list. No checkout, catalog, credentials or evidence is copied.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { macosArchive } from '../apps/api/components.mjs';

if (process.platform !== 'darwin' || process.arch !== 'arm64')
  throw Error('Build this Apple silicon package on an Apple silicon Mac with Swift installed.');
const version = '22.23.2';
const prefix = 'node-v' + version + '-darwin-arm64';
const checksum = '61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const output = 'artifacts/downloads';
await mkdir(output, { recursive: true });
const build = await mkdtemp(join(output, '.macos-'));
const stage = join(build, 'qa-buddy-macos-arm64');
try {
  await mkdir(stage, { recursive: true });
  const runtimeUrl = 'https://nodejs.org/dist/v' + version + '/' + prefix + '.tar.gz';
  const runtime = new Uint8Array(
    await (await fetch(runtimeUrl, { signal: AbortSignal.timeout(120000) })).arrayBuffer(),
  );
  if (hash(runtime) !== checksum) throw Error('macOS Node.js checksum mismatch.');
  const archive = join(build, 'node.tar.gz');
  await writeFile(archive, runtime);
  execFileSync('tar', ['-xzf', archive, '-C', build, prefix + '/bin/node', prefix + '/LICENSE']);
  await mkdir(join(stage, 'node', 'bin'), { recursive: true });
  await copyFile(join(build, prefix, 'bin', 'node'), join(stage, 'node', 'bin', 'node'));
  await copyFile(join(build, prefix, 'LICENSE'), join(stage, 'licenses-Node.txt'));
  execFileSync('swiftc', [
    '-O',
    'infra/macos/agent/Agent.swift',
    '-framework',
    'Cocoa',
    '-framework',
    'ApplicationServices',
    '-o',
    join(stage, 'qa-buddy-macos-agent'),
  ]);
  const copy = async (source, target = source) => {
    const destination = join(stage, target);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  };
  for (const name of ['README.txt', 'launcher.mjs', 'Start Runner.command', 'Open Dashboard.command'])
    await copy('infra/macos/portable/' + name, name);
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
    await copy('apps/runner/' + name + '.mjs');
  await copy('LICENSE');
  await copy('apps/api/http.mjs');
  for (const name of ['LICENSE', 'package.json']) await copy('node_modules/pngjs/' + name);
  for (const name of await (await import('node:fs/promises')).readdir('node_modules/pngjs/lib'))
    if (name.endsWith('.js')) await copy('node_modules/pngjs/lib/' + name);
  await chmod(join(stage, 'node', 'bin', 'node'), 0o755);
  await chmod(join(stage, 'qa-buddy-macos-agent'), 0o755);
  await chmod(join(stage, 'Start Runner.command'), 0o755);
  await chmod(join(stage, 'Open Dashboard.command'), 0o755);
  execFileSync('zip', ['-qry', macosArchive, 'qa-buddy-macos-arm64'], { cwd: build });
  const bytes = await readFile(join(build, macosArchive));
  await rename(join(build, macosArchive), join(output, macosArchive));
  await writeFile(join(output, macosArchive + '.sha256'), hash(bytes) + '\n');
  console.log(join(output, macosArchive), bytes.length, 'bytes\nSHA-256', hash(bytes));
} finally {
  await rm(build, { recursive: true, force: true });
}
