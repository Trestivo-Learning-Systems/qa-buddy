// Stage a verified source archive beside the current installation. Never update in place.
import { createHash } from 'node:crypto';
import { copyFile, chmod, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';

const maxArchive = 64 * 1024 * 1024;
const maxFiles = 8000;
const maxExpanded = 700 * 1024 * 1024;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const privatePaths = [
  '.env',
  'data/apps.json',
  'data/central-bind.json',
  'data/central-tls',
  'data/paired-runners.enc',
  'data/auth-state',
  'data/fixtures',
  'data/evidence',
  'data/visuals',
  'data/knowledge',
  'data/briefings',
  'data/projects',
];
const releaseRoots = new Set([
  '.env.example',
  '.github',
  '.gitignore',
  'Recover QA Buddy.cmd',
  'Recover QA Buddy.command',
  'LICENSE',
  'PLAN.md',
  'README.md',
  'apps',
  'compose.yaml',
  'docs',
  'infra',
  'package-lock.json',
  'package.json',
  'packages',
  'playwright.config.ts',
  'scripts',
  'Start QA Buddy.cmd',
  'Start QA Buddy.command',
  'Stop QA Buddy.cmd',
  'Stop QA Buddy.command',
  'tests',
  'tsconfig.json',
]);

function validSha(value) {
  if (!/^[a-f0-9]{64}$/i.test(value || '')) throw Error('Enter the trusted 64-character SHA-256 value.');
  return value.toLowerCase();
}

function composeName(current) {
  const value = basename(current)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  if (!value) throw Error('The current installation folder has no usable Compose project name.');
  return value;
}

function safeEntry(name) {
  const directory = name.endsWith('/');
  const comparable = directory ? name.slice(0, -1) : name;
  if (
    !comparable.startsWith('qa-buddy') ||
    (comparable !== 'qa-buddy' && !comparable.startsWith('qa-buddy/')) ||
    name.includes('\\') ||
    name.includes('\0') ||
    name.startsWith('/') ||
    comparable
      .split('/')
      .some(
        (part) =>
          !part ||
          /[. ]$|[<>:"|?*\x00-\x1f]/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw Error('Archive contains an unsafe path.');
  const result = comparable === 'qa-buddy' ? '' : comparable.slice('qa-buddy/'.length);
  if (!result) return result;
  const [root] = result.split('/');
  if (!releaseRoots.has(root) || root === 'data' || root === '.env')
    throw Error('Archive contains a path not allowed in a QA Buddy source release.');
  return result;
}

async function regular(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Private settings must be regular files.');
  return info;
}

async function safeDirectory(path, label) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== 'win32' && info.mode & 0o022))
    throw Error(label + ' must be a private, non-symlink directory.');
}

async function copyPrivate(source, destination) {
  const copied = [];
  try {
    await safeDirectory(join(source, 'data'), 'The private data directory');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  async function copy(from, to) {
    const info = await lstat(from);
    if (info.isSymbolicLink()) throw Error('Private settings cannot contain symbolic links.');
    if (info.isDirectory()) {
      await mkdir(to, { recursive: true, mode: 0o700 });
      for (const name of await readdir(from)) await copy(join(from, name), join(to, name));
      return;
    }
    await regular(from);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await copyFile(from, to, 0);
    await chmod(to, 0o600);
    copied.push(relative(destination, to).split(sep).join('/'));
  }
  for (const name of privatePaths) {
    const from = join(source, name);
    try {
      await copy(from, join(destination, name));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const env = join(destination, '.env');
  try {
    let text = await readFile(env, 'utf8');
    if (!/^\s*(?:export\s+)?COMPOSE_PROJECT_NAME\s*=/m.test(text)) {
      text += (text.endsWith('\n') ? '' : '\n') + 'COMPOSE_PROJECT_NAME=' + composeName(source) + '\n';
      await writeFile(env, text, { mode: 0o600 });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Keep only the fixed, checksum-verified runner downloads. Never copy arbitrary build artifacts.
  for (const dir of ['artifacts', 'artifacts/downloads']) {
    try {
      await safeDirectory(join(source, dir), 'The local downloads folder');
    } catch (error) {
      if (error.code === 'ENOENT') return copied;
      throw error;
    }
  }
  for (const runner of ['windows-x64', 'macos-arm64']) {
    const name = 'artifacts/downloads/qa-buddy-' + runner + '.zip';
    const path = join(source, name);
    try {
      await regular(path);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    await regular(path + '.sha256');
    const expected = validSha((await readFile(path + '.sha256', 'utf8')).trim());
    const bytes = await readFile(path);
    if (sha(bytes) !== expected) throw Error('Existing runner download checksum mismatch.');
    await mkdir(join(destination, 'artifacts/downloads'), { recursive: true, mode: 0o700 });
    await writeFile(join(destination, name), bytes, { flag: 'wx', mode: 0o600 });
    await writeFile(join(destination, name + '.sha256'), expected + '\n', { flag: 'wx', mode: 0o600 });
  }
  return copied;
}

export async function stageUpdate({ archive, checksum, current, destination } = {}) {
  const expected = validSha(checksum);
  if (!current || !archive) throw Error('Choose the current installation and verified source ZIP.');
  const source = resolve(current || '');
  const sourceLink = await lstat(source).catch(() => null);
  const sourceInfo = await stat(source).catch(() => null);
  if (
    sourceLink?.isSymbolicLink() ||
    !sourceInfo?.isDirectory() ||
    !(await stat(join(source, 'package.json')).catch(() => null))?.isFile()
  )
    throw Error('Choose the current QA Buddy installation folder.');
  const archivePath = resolve(archive || '');
  const archiveInfo = await regular(archivePath);
  if (!archiveInfo.size || archiveInfo.size > maxArchive)
    throw Error('Update archive exceeds the 64 MiB limit.');
  const bytes = await readFile(archivePath);
  if (sha(bytes) !== expected) throw Error('Update archive checksum does not match the trusted value.');
  const parent = dirname(source);
  await safeDirectory(parent, 'The installation parent folder');
  const target = resolve(destination || join(parent, basename(source) + '-update-' + expected.slice(0, 12)));
  if (dirname(target) !== parent || target === source)
    throw Error('Updates must be staged as a sibling of the current installation.');
  if (
    await lstat(target).then(
      () => true,
      () => false,
    )
  )
    throw Error('The update folder already exists. Choose another version or remove it after review.');
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  let created = false;
  try {
    const entries = await reader.getEntries();
    if (!entries.length || entries.length > maxFiles) throw Error('Archive has an invalid number of files.');
    let expanded = 0;
    const seen = new Set();
    for (const entry of entries) {
      if (entry.encrypted || entry.symlink)
        throw Error('Encrypted archives and symbolic links are not supported.');
      const name = safeEntry(entry.filename);
      if (!entry.directory && (!name || seen.has(name)))
        throw Error('Archive contains duplicate or invalid entries.');
      if (!entry.directory) seen.add(name);
      expanded += entry.uncompressedSize || 0;
      if (expanded > maxExpanded || entry.uncompressedSize > 80 * 1024 * 1024)
        throw Error('Archive expands beyond the safe limit.');
    }
    for (const name of [
      'package.json',
      'package-lock.json',
      'compose.yaml',
      'Start QA Buddy.command',
      'Start QA Buddy.cmd',
      'Stop QA Buddy.command',
      'Stop QA Buddy.cmd',
      'Recover QA Buddy.command',
      'Recover QA Buddy.cmd',
    ])
      if (!seen.has(name)) throw Error('Archive is not a complete QA Buddy source release.');
    await mkdir(target, { recursive: false, mode: 0o700 });
    created = true;
    for (const entry of entries) {
      if (entry.directory) continue;
      const output = resolve(target, safeEntry(entry.filename));
      if (!output.startsWith(target + sep)) throw Error('Archive extraction path escaped the update folder.');
      await mkdir(dirname(output), { recursive: true, mode: 0o755 });
      const contents = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
      await writeFile(output, contents, { flag: 'wx', mode: entry.executable ? 0o755 : 0o644 });
    }
    const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
    const lock = JSON.parse(await readFile(join(target, 'package-lock.json'), 'utf8'));
    if (
      manifest.name !== 'jca-qa-buddy' ||
      !manifest.version ||
      manifest.name !== lock.name ||
      manifest.version !== lock.version ||
      !lock.lockfileVersion
    )
      throw Error('Expected a matching QA Buddy package manifest and dependency lock.');
    const copied = await copyPrivate(source, target);
    const notice =
      [
        'QA Buddy update staged. Current installation was not changed.',
        'Current: ' + source,
        'Staged: ' + target,
        'Archive SHA-256: ' + expected,
        'Private files copied: ' + (copied.join(', ') || 'none'),
        'Review the staged folder, then run Start QA Buddy from here. Keep the current folder for rollback.',
        'Local owners can sign in as usual or choose “Change username and password” in the browser.',
        'Both folders use the same database. A changed sign-in also applies after a folder rollback.',
      ].join('\n') + '\n';
    await writeFile(join(target, 'UPDATE-READY.txt'), notice, { flag: 'wx', mode: 0o600 });
    return { target, copied, checksum: expected };
  } catch (error) {
    if (created) await rm(target, { recursive: true, force: true });
    throw error;
  } finally {
    await reader.close();
  }
}

async function guided() {
  const { createInterface } = await import('node:readline/promises');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const current = process.cwd();
    console.log('Staging a new version beside ' + current);
    const archive = (await prompt.question('Verified source ZIP path: ')).trim().replace(/^"(.*)"$/, '$1');
    const checksum = (await prompt.question('Trusted SHA-256: ')).trim();
    const result = await stageUpdate({ current, archive, checksum });
    console.log('Update staged at ' + result.target + '. Review UPDATE-READY.txt before switching.');
  } finally {
    prompt.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const index = args.indexOf(name);
    return index < 0 ? undefined : args[index + 1];
  };
  if (!args.length || args.includes('--guided')) await guided();
  else {
    if (
      !args.every(
        (arg, index) =>
          ['--archive', '--sha', '--current', '--destination'].includes(arg) ||
          (index > 0 && ['--archive', '--sha', '--current', '--destination'].includes(args[index - 1])),
      )
    )
      throw Error('Use --guided or --current PATH --archive PATH --sha SHA-256 [--destination PATH].');
    const result = await stageUpdate({
      current: value('--current'),
      archive: value('--archive'),
      checksum: value('--sha'),
      destination: value('--destination'),
    });
    console.log('Update staged at ' + result.target);
  }
}
