import { configureRunner } from './apps/runner/team-client.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const agent = fileURLToPath(new URL('./QABuddy.DesktopAgent.exe', import.meta.url));

function checkAgent() {
  const reply = execFileSync(agent, [], {
    input: '{"op":"check-protocol"}\n',
    timeout: 30000,
    encoding: 'utf8',
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: tmpdir(),
      TMP: tmpdir(),
      LOCALAPPDATA: process.env.LOCALAPPDATA,
    },
  });
  if (!JSON.parse(reply).error?.includes('Unsupported op')) throw Error('Unexpected agent response.');
}

// The saved token is tied to this Windows user and this exact approved executable.
// PowerShell only receives fixed commands. Credentials go through pipes, never argv.
function protect(text, encrypt) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const action = encrypt
    ? '$data=[Text.Encoding]::UTF8.GetBytes($line); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($data,$null,"CurrentUser"))'
    : '$data=[Convert]::FromBase64String($line); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($data,$null,"CurrentUser"))';
  return execFileSync(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Security; $line=[Console]::ReadLine(); ' +
        action,
    ],
    { input: text + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 },
  ).trim();
}

async function runnerToken(prompt, id, path, hide) {
  if (process.env.PACK_RUNNER_TOKEN) return process.env.PACK_RUNNER_TOKEN;
  const dir = join(process.env.LOCALAPPDATA, 'QA Buddy', 'Runners');
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        id,
        path.toLowerCase(),
        ...(process.env.PACK_RUNNER_SERVER ? [process.env.PACK_RUNNER_SERVER] : []),
      ]),
    )
    .digest('hex');
  const file = join(dir, key + '.dpapi');
  if (!process.env.PACK_RUNNER_PAIR_CODE) {
    try {
      const previous = readFileSync(file, 'utf8');
      if (
        !/^n(o)?$/i.test(
          (await prompt.question('Reuse the saved connection for this application? [Y/n] ')).trim(),
        )
      )
        return protect(previous, false);
    } catch (error) {
      if (error.code !== 'ENOENT') console.log('Saved connection unavailable. Pair this desktop again.');
    }
  }
  hide();
  let code = process.env.PACK_RUNNER_PAIR_CODE;
  if (!code) {
    process.stdout.write('Pairing code from Connections (hidden, Enter for manual token): ');
    code = (await prompt.question('')).trim().toUpperCase();
    process.stdout.write('\n');
  }
  if (!code) {
    process.stdout.write('Private runner token (hidden): ');
    const manual = await prompt.question('');
    process.stdout.write('\n');
    return manual;
  }
  if (!/^[A-F0-9]{32}$/.test(code)) throw Error('Use the 32-character pairing code from Connections.');
  process.env.PACK_RUNNER_PAIR_CODE = code;
  const token = randomBytes(32).toString('hex');
  const protectedToken = protect(token, true);
  process.once('qa-runner-paired', () => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = file + '.' + randomBytes(8).toString('hex');
      writeFileSync(temp, protectedToken, { flag: 'wx' });
      renameSync(temp, file);
      console.log('Connection saved for this Windows account.');
    } catch {
      console.warn('Could not save this connection. Pair again after restarting.');
    }
  });
  return token;
}

async function start() {
  if (process.platform !== 'win32') throw Error('Use a Windows x64 desktop.');
  console.log('QA Buddy · Windows desktop runner\nChecking the bundled agent…');
  checkAgent();
  if (process.argv.includes('--check')) {
    await import('./apps/runner/engine.mjs');
    console.log('Agent and runner modules ready.');
    return;
  }
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  let path, backend, id, token;
  let marker = process.env.QA_BUDDY_WINDOWS_SIGNED_IN_MARKER?.trim();
  try {
    id = (await prompt.question('Application ID [windows-qa]: ')).trim() || 'windows-qa';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(id)) throw Error('Invalid application ID.');
    const input = (await prompt.question('Full path to the approved test app (.exe): '))
      .trim()
      .replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(input)) throw Error('Enter an absolute path.');
    path = await realpath(input);
    const folder = dirname(path);
    const broad = [
      parse(path).root,
      process.env.SystemRoot,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
    ];
    if (
      !/^[A-Za-z]:\\.+\.exe$/i.test(path) ||
      path.includes(';') ||
      !(await stat(path)).isFile() ||
      broad.some((dir) => dir?.toLowerCase() === folder.toLowerCase())
    )
      throw Error('Choose a local EXE in a dedicated product directory.');
    backend = (await prompt.question('Automation backend [uia3] or uia2: ')).trim().toLowerCase() || 'uia3';
    if (!['uia3', 'uia2'].includes(backend)) throw Error('Choose uia2 or uia3.');
    if (
      !marker &&
      !process.env.PACK_RUNNER_TOKEN &&
      !process.env.PACK_RUNNER_PAIR_CODE &&
      /^y(es)?$/i.test((await prompt.question('Wait for Microsoft browser sign-in? [y/N] ')).trim())
    ) {
      marker = (await prompt.question('Exact native identity label after sign-in (no secrets): ')).trim();
      if (!marker) throw Error('Use a unique visible label of 1–200 characters.');
    }
    if (marker) {
      if (marker.length > 200) throw Error('Use a unique visible label of 1–200 characters.');
      process.env.QA_BUDDY_WINDOWS_HANDOFF_MS ||= '150000';
      const wait = Number(process.env.QA_BUDDY_WINDOWS_HANDOFF_MS);
      if (
        !/^\d+$/.test(process.env.QA_BUDDY_WINDOWS_HANDOFF_MS) ||
        !Number.isInteger(wait) ||
        wait < 1000 ||
        wait > 180000
      )
        throw Error('Use a sign-in wait of 1000–180000 ms.');
      console.log('Pair with the windows-sso profile. Allow ' + wait / 1000 + ' seconds for sign-in.');
      console.log('Optional one-time account picker in the system browser:');
      console.log('Edge or Chrome · Load unpacked from ' + join(dirname(agent), 'signin', 'chromium'));
      console.log(
        'Firefox · Load the temporary add-on ' + join(dirname(agent), 'signin', 'firefox', 'manifest.json'),
      );
      console.log(
        'Open the QA Buddy extension in the test browser and arm it before the test. See README.txt.',
      );
    }
    await configureRunner(prompt);
    token = await runnerToken(prompt, id, path, () => {
      muted = true;
    });
    if (!/^[!-~]{24,}$/.test(token)) throw Error('Use at least 24 printable characters without spaces.');
  } finally {
    prompt.close();
  }
  const folder = await mkdtemp(join(tmpdir(), 'qa-buddy-'));
  try {
    const catalog = join(folder, 'apps.json');
    const profiles = marker ? [{ id: 'windows-sso', method: 'existing', verifyText: marker }] : [];
    await writeFile(catalog, JSON.stringify([{ id, kind: 'windows', path, backend, profiles }]), {
      mode: 0o600,
    });
    Object.assign(process.env, {
      PACK_APPS_FILE: catalog,
      PACK_RUNNER_TOKEN: token,
      QA_BUDDY_WINDOWS_AGENT: agent,
      QA_BUDDY_DESKTOP_ALLOWLIST: dirname(path),
      QA_BUDDY_DESKTOP_ARTIFACTS: join(tmpdir(), 'QA-Buddy-Evidence'),
    });
    console.log('Serving ' + id + ' only. Keep the desktop unlocked. Press Ctrl+C to stop.');
    await import('./apps/runner/server.mjs');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
start().catch((error) => {
  console.error('Runner could not start:', error.message);
  process.exitCode = 1;
});
