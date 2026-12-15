#!/usr/bin/env node
/**
 * Securely captures the Savant API key and stores it outside the repo.
 *
 *   npm run key:capture            # macOS Keychain (default)
 *   npm run key:capture:file       # 0600 file at data/savant-api-key
 *   printf '%s\n' "$KEY" | node scripts/capture-key.mjs --store file
 *
 * The key is never printed, logged, written to shell history, or placed in
 * process arguments. Input is hidden on TTYs and confirmed twice.
 */
import { createInterface } from 'node:readline';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { normalizeKey } from '../packages/ai-gateway/config.mjs';

function parseArgs(argv) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  return {
    store: opt('store', 'keychain'),
    account: opt('account', process.env.SAVANT_API_KEY_ACCOUNT ?? 'pack'),
    service: opt('service', process.env.SAVANT_API_KEY_SERVICE ?? 'savant-api-key'),
    file: resolve(opt('file', process.env.SAVANT_API_KEY_FILE ?? 'data/savant-api-key')),
    force: argv.includes('--force'),
  };
}

function fail(message) {
  console.error(`\n[error] ${message}`);
  process.exit(1);
}

async function readHidden(prompt) {
  if (!process.stdin.isTTY) {
    // Piped input: read a single line, no echo concerns and no confirmation.
    const rl = createInterface({ input: process.stdin });
    for await (const line of rl) return line.trim();
    return '';
  }

  process.stdout.write(prompt);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = () => {}; // suppress echo of the secret
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  try {
    return (await new Promise((resolveQuestion) => rl.question('', resolveQuestion))).trim();
  } finally {
    process.stdin.setRawMode(wasRaw);
    rl.close();
    process.stdout.write('\n');
  }
}

const opts = parseArgs(process.argv.slice(2));

if (!['keychain', 'file'].includes(opts.store)) {
  fail(`Unknown store "${opts.store}". Use --store keychain or --store file.`);
}

const key = normalizeKey(await readHidden('Savant API key (input hidden): '));
if (process.stdin.isTTY) {
  const confirm = normalizeKey(await readHidden('Confirm the key: '));
  if (key !== confirm) fail('Keys do not match. Nothing was stored.');
}

if (opts.store === 'keychain') {
  if (process.platform !== 'darwin') {
    fail('Keychain storage is macOS-only. Re-run with --store file.');
  }
  const exists =
    spawnSync('security', ['find-generic-password', '-a', opts.account, '-s', opts.service], {
      stdio: 'ignore',
    }).status === 0;
  if (exists && !opts.force) {
    fail(`A Keychain entry already exists for ${opts.service}/${opts.account}. Re-run with --force to replace it.`);
  }
  if (exists) {
    execFileSync('security', ['delete-generic-password', '-a', opts.account, '-s', opts.service], {
      stdio: 'ignore',
    });
  }
  // -w reads the secret from stdin, so it never appears in argv or `ps`.
  execFileSync('security', ['add-generic-password', '-a', opts.account, '-s', opts.service, '-w'], {
    input: `${key}\n${key}\n`,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  console.log(`\n[ok] Stored in the macOS Keychain: service="${opts.service}" account="${opts.account}".`);
  console.log('     The gateway reads it automatically at startup. Remove with:');
  console.log(`     security delete-generic-password -a ${opts.account} -s ${opts.service}`);
} else {
  const dir = dirname(opts.file);
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(opts.file, `${key}\n`, { mode: 0o600, flag: opts.force ? 'w' : 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') fail(`${opts.file} already exists. Re-run with --force to replace it.`);
    throw err;
  }
  chmodSync(opts.file, 0o600);
  console.log(`\n[ok] Stored in ${opts.file} with mode 0600.`);
  console.log('     The gateway reads it automatically at startup.');
}
