import { configureRunner } from './apps/runner/team-client.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { rename, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const agent = join(here, 'qa-buddy-macos-agent');
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;

function checkAgent() {
  const output = execFileSync(agent, [], { input: '', encoding: 'utf8', timeout: 30000 });
  if (output) throw Error('The bundled accessibility agent produced unexpected output.');
}

const runnerFolder = join(homedir(), 'Library', 'Application Support', 'QA Buddy', 'runner');
const runnerToken = (id, app) =>
  join(
    runnerFolder,
    createHash('sha256')
      .update(id + '\0' + app + (process.env.PACK_RUNNER_SERVER ? '\0' + process.env.PACK_RUNNER_SERVER : ''))
      .digest('hex') + '.token',
  );

async function readSavedToken(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.mode & 0o077) return null;
    const token = (await readFile(path, 'utf8')).trim();
    return /^[!-~]{24,}$/.test(token) ? token : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveToken(path, token) {
  await mkdir(runnerFolder, { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomBytes(8).toString('hex');
  await writeFile(temporary, token + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
}

async function run() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw Error('This download requires Apple silicon macOS.');
  checkAgent();
  if (process.argv.includes('--check')) {
    await import('./apps/runner/engine.mjs');
    console.log('QA Buddy macOS runner is ready.');
    return;
  }
  let quiet = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!quiet) process.stdout.write(chunk);
      done();
    },
  });
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const secret = async (message) => {
    process.stdout.write(message);
    quiet = true;
    try {
      return (await prompt.question('')).trim();
    } finally {
      quiet = false;
      process.stdout.write('\n');
    }
  };
  let id, app, token, pairCode;
  try {
    id = (await prompt.question('Application ID [macos-qa]: ')).trim() || 'macos-qa';
    if (!idPattern.test(id)) throw Error('Invalid application ID.');
    app = await realpath((await prompt.question('Full path to the approved application (.app): ')).trim());
    if (!isAbsolute(app) || !app.endsWith('.app') || !(await stat(app)).isDirectory())
      throw Error('Enter an existing absolute .app path.');
    await configureRunner(prompt);
    const saved = await readSavedToken(runnerToken(id, app));
    if (process.env.PACK_RUNNER_TOKEN) {
      token = process.env.PACK_RUNNER_TOKEN;
      if (!/^[!-~]{24,}$/.test(token))
        throw Error('PACK_RUNNER_TOKEN needs at least 24 printable characters without spaces.');
      console.log('Using the manually supplied runner token.');
    } else if (
      saved &&
      !/^n/i.test((await prompt.question('Reuse the saved runner connection? [Y/n] ')).trim())
    ) {
      token = saved;
      console.log('Using the saved runner token.');
    } else {
      const manual = /^m/i.test(
        (await prompt.question('Pair this runner [P] or enter a token manually [m]? ')).trim(),
      );
      token = manual ? await secret('Private runner token (hidden): ') : randomBytes(32).toString('hex');
      if (!/^[!-~]{24,}$/.test(token)) throw Error('Use at least 24 printable characters without spaces.');
      if (!manual) {
        pairCode = (
          process.env.PACK_RUNNER_PAIR_CODE ||
          (await secret('Pairing code from QA Buddy Connections (hidden): ')).trim()
        ).toUpperCase();
        if (!/^[A-F0-9]{32}$/.test(pairCode))
          throw Error('Pairing codes contain exactly 32 uppercase hexadecimal characters.');
      }
    }
  } finally {
    prompt.close();
  }
  const folder = await mkdtemp(join(tmpdir(), 'qa-buddy-'));
  try {
    const catalog = join(folder, 'apps.json');
    await writeFile(catalog, JSON.stringify([{ id, kind: 'macos', path: app }]));
    Object.assign(process.env, {
      PACK_APPS_FILE: catalog,
      PACK_RUNNER_TOKEN: token,
      QA_BUDDY_MACOS_AGENT: agent,
      QA_BUDDY_DESKTOP_ARTIFACTS: join(homedir(), 'Library', 'Caches', 'QA-Buddy-Evidence'),
      ...(pairCode ? { PACK_RUNNER_PAIR_CODE: pairCode } : {}),
    });
    if (pairCode)
      process.once('qa-runner-paired', () =>
        saveToken(runnerToken(id, app), token).then(
          () => console.log('Pairing saved for this app and macOS user.'),
          () => console.log('Pairing worked, but the token could not be saved. Pair again after restart.'),
        ),
      );
    console.log('Serving ' + id + ' only. Keep this console open. Press Ctrl+C to stop.');
    await import('./apps/runner/server.mjs');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
run().catch((error) => {
  console.error('Runner could not start:', error.message);
  process.exitCode = 1;
});
