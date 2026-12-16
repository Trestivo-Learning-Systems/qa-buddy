import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ZipWriter, TextReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { stageUpdate } from './stage-update.mjs';

const digest = (data) => createHash('sha256').update(data).digest('hex');
async function archive(path, files) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, contents] of Object.entries(files)) await writer.add(name, new TextReader(contents));
  const bytes = await writer.close();
  await writeFile(path, bytes);
  return digest(bytes);
}
const launchers = Object.fromEntries(
  [
    'Start QA Buddy.command',
    'Start QA Buddy.cmd',
    'Stop QA Buddy.command',
    'Stop QA Buddy.cmd',
    'Recover QA Buddy.command',
    'Recover QA Buddy.cmd',
  ].map((name) => ['qa-buddy/' + name, 'launcher']),
);
async function current(root) {
  const folder = join(root, 'qa-buddy-live');
  await mkdir(join(folder, 'data', 'auth-state'), { recursive: true });
  await writeFile(join(folder, 'package.json'), '{}');
  await writeFile(join(folder, '.env'), 'PACK_DB_PASSWORD=private\n');
  await writeFile(join(folder, 'data', 'apps.json'), '[]');
  await mkdir(join(folder, 'data', 'central-tls'));
  await writeFile(join(folder, 'data', 'central-tls', 'key.pem'), 'fixture');
  await writeFile(join(folder, 'data', 'central-bind.json'), '["127.0.0.1"]');
  await writeFile(join(folder, 'data', 'paired-runners.enc'), 'sealed');
  await writeFile(join(folder, 'data', 'auth-state', 'operator.enc'), 'encrypted');
  return folder;
}

test('stages a verified release beside the current installation and carries private settings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = await current(root);
  const source = join(root, 'release.zip');
  const checksum = await archive(source, {
    'qa-buddy/': '',
    'qa-buddy/package.json': '{"name":"jca-qa-buddy","version":"next"}',
    'qa-buddy/package-lock.json': '{"name":"jca-qa-buddy","version":"next","lockfileVersion":3}',
    'qa-buddy/compose.yaml': 'services: {}',
    'qa-buddy/scripts/new.mjs': 'export default 1;',
    ...launchers,
  });
  const runner = 'artifacts/downloads/qa-buddy-windows-x64.zip';
  await mkdir(join(live, 'artifacts/downloads'), { recursive: true });
  await writeFile(join(live, runner), 'test');
  await writeFile(join(live, runner + '.sha256'), digest('test'));
  const result = await stageUpdate({ current: live, archive: source, checksum });
  assert.equal(await readFile(join(result.target, runner), 'utf8'), 'test');
  await assert.rejects(stageUpdate({ current: live, archive: source, checksum }), /already exists/);
  assert.notEqual(result.target, live);
  assert.equal(await readFile(join(result.target, 'data', 'central-tls', 'key.pem'), 'utf8'), 'fixture');
  assert.equal(await readFile(join(result.target, 'data', 'central-bind.json'), 'utf8'), '["127.0.0.1"]');
  assert.equal(
    await readFile(join(result.target, 'package.json'), 'utf8'),
    '{"name":"jca-qa-buddy","version":"next"}',
  );
  assert.equal(
    await readFile(join(result.target, 'package-lock.json'), 'utf8'),
    '{"name":"jca-qa-buddy","version":"next","lockfileVersion":3}',
  );
  await assert.rejects(readFile(join(result.target, '.qa-buddy-install.json')));
  assert.match(
    await readFile(join(result.target, '.env'), 'utf8'),
    /PACK_DB_PASSWORD=private\nCOMPOSE_PROJECT_NAME=qa-buddy-live/,
  );
  assert.equal(
    await readFile(join(result.target, 'data', 'auth-state', 'operator.enc'), 'utf8'),
    'encrypted',
  );
  assert.equal(await readFile(join(live, 'package.json'), 'utf8'), '{}');
  assert.match(
    await readFile(join(result.target, 'UPDATE-READY.txt'), 'utf8'),
    /Current installation was not changed/,
  );
});

test('rejects malformed checksums and leaves no destination behind', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = await current(root);
  const source = join(root, 'release.zip');
  const checksum = await archive(source, {
    'qa-buddy/package.json': '{}',
    'qa-buddy/package-lock.json': '{}',
    'qa-buddy/compose.yaml': 'services: {}',
    ...launchers,
  });
  await assert.rejects(stageUpdate({ current: live, archive: source, checksum: 'wrong' }), /SHA-256/);
  await assert.rejects(
    stageUpdate({
      current: live,
      archive: source,
      checksum: checksum.replace(/^./, (c) => (c === '0' ? '1' : '0')),
    }),
    /checksum/,
  );
  assert.deepEqual((await (await import('node:fs/promises')).readdir(root)).sort(), [
    'qa-buddy-live',
    'release.zip',
  ]);
});

test('rejects traversal, symbolic links and non-release archives before extraction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = await current(root);
  const source = join(root, 'unsafe.zip');
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add('qa-buddy/package.json', new TextReader('{}'));
  await writer.add('qa-buddy/compose.yaml', new TextReader('services: {}'));
  await writer.add('qa-buddy/../outside', new TextReader('no'));
  const bytes = await writer.close();
  await writeFile(source, bytes);
  await assert.rejects(
    stageUpdate({ current: live, archive: source, checksum: digest(bytes) }),
    /Unsafe filename|unsafe path/,
  );
  await assert.rejects(
    stageUpdate({ current: live, archive: join(root, 'missing.zip'), checksum: digest(bytes) }),
  );
  const links = join(root, 'links.zip');
  const linkWriter = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await linkWriter.add('qa-buddy/package.json', new TextReader('{}'));
  await linkWriter.add('qa-buddy/compose.yaml', new TextReader('services: {}'));
  await linkWriter.add('qa-buddy/link', new TextReader('../outside'), { unixMode: 0o120777 });
  const linkBytes = await linkWriter.close();
  await writeFile(links, linkBytes);
  await assert.rejects(
    stageUpdate({ current: live, archive: links, checksum: digest(linkBytes) }),
    /symbolic links/,
  );
  const privatePayload = join(root, 'private.zip');
  const privateChecksum = await archive(privatePayload, {
    'qa-buddy/package.json': '{}',
    'qa-buddy/package-lock.json': '{}',
    'qa-buddy/compose.yaml': 'services: {}',
    'qa-buddy/.env': 'untrusted=true',
    ...launchers,
  });
  await assert.rejects(
    stageUpdate({ current: live, archive: privatePayload, checksum: privateChecksum }),
    /not allowed/,
  );
  const windowsPath = join(root, 'windows-path.zip');
  const windowsChecksum = await archive(windowsPath, {
    'qa-buddy\\package.json': '{}',
    'qa-buddy/compose.yaml': 'services: {}',
    ...launchers,
  });
  await assert.rejects(
    stageUpdate({ current: live, archive: windowsPath, checksum: windowsChecksum }),
    /unsafe path/,
  );
});

test(
  'updater preserves Unix launcher permissions from a release archive',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'qa-update-git-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'source.zip');
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    for (const [name, text] of Object.entries({
      ...launchers,
      'qa-buddy/package.json': '{"name":"jca-qa-buddy","version":"v1"}',
      'qa-buddy/package-lock.json': '{"name":"jca-qa-buddy","version":"v1","lockfileVersion":3}',
      'qa-buddy/compose.yaml': 'services: {}',
    }))
      await writer.add(name, new TextReader(text), {
        unixMode: name.endsWith('.command') ? 0o100755 : 0o100644,
      });
    const bytes = await writer.close();
    await writeFile(source, bytes);
    const result = await stageUpdate({
      current: await current(root),
      archive: source,
      checksum: digest(bytes),
    });
    assert((await stat(join(result.target, 'Start QA Buddy.command'))).mode & 0o100);
    assert.equal((await stat(join(result.target, 'package.json'))).mode & 0o100, 0);
  },
);
