// Run on the server after local first-run setup. Never store credentials in the guided answers.
import { interfaces, validateAddresses, saveAddresses } from '../apps/central/addresses.mjs';
import { testCertificate } from '../apps/central/certificate.mjs';
import { open, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createInterface } from 'node:readline/promises';
import pg from 'pg';
import { serverSettings } from '../apps/central/config.mjs';
import { readTeam } from '../apps/api/access.mjs';
import { entra } from '../apps/central/entra.mjs';

const env = process.env;
const checkOnly = process.argv.includes('--check');
const rebind = process.argv.includes('--addresses');
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (label) => (await prompt.question(label)).trim();
const yes = async (message) => (await ask(message + ' [y/N] ')).toLowerCase() === 'y';
const list = () => {
  const rows = interfaces();
  rows.forEach(({ address, name, internal }, i) =>
    console.log('  ' + (i + 1) + '. ' + address + ' · ' + name + (internal ? ' · local only' : '')),
  );
  return rows;
};
async function choose() {
  const rows = list();
  if (env.PACK_CENTRAL_BIND)
    throw Error(
      'PACK_CENTRAL_BIND is set. Edit the comma-separated list there or remove it for dashboard control.',
    );
  const input =
    (await ask('Server addresses by number or IP, separated by commas [127.0.0.1] ')) || '127.0.0.1';
  return validateAddresses(
    input.split(',').map((v) => {
      const item = v.trim();
      return /^\d+$/.test(item) ? rows[Number(item) - 1]?.address : item;
    }),
    rows,
  );
}

let generated,
  saved = false;
try {
  if (process.argv.includes('--list-addresses')) list();
  else await setup();
} finally {
  prompt.close();
  if (generated && !saved) await rm(generated.directory, { recursive: true, force: true });
}

async function setup() {
  const values = {};
  let selected;
  if (rebind && !checkOnly) {
    selected = await choose();
  } else if (!checkOnly) {
    const settings = parseEnv(await readFile('.env', 'utf8'));
    if (Object.keys(settings).some((key) => key.startsWith('PACK_CENTRAL_') || key === 'QA_BUDDY_MODE'))
      throw Error(
        'Server settings already present. Use --addresses to change listeners or --check to verify.',
      );
    console.log('Keep your database and library in Default Project. Stop QA Buddy before switching modes.');
    values.PACK_CENTRAL_ORIGIN = await ask('Team HTTPS address (example https://qa.example.org:8443) ');
    selected = await choose();
    if (
      process.argv.includes('--self-signed') ||
      (await yes('Generate a 30-day self-signed certificate for testing?'))
    ) {
      generated = await testCertificate(values.PACK_CENTRAL_ORIGIN);
      values.PACK_CENTRAL_CERT = generated.cert;
      values.PACK_CENTRAL_KEY = generated.key;
    } else {
      for (const key of ['CERT', 'KEY']) {
        const path = await ask(key === 'CERT' ? 'Certificate chain PEM path ' : 'Private key PEM path ');
        if (!path) throw Error('Provide both PEM paths.');
        values['PACK_CENTRAL_' + key] = resolve(path.replace(/^"(.*)"$/, '$1'));
      }
    }
    values.QA_BUDDY_MODE = 'central';
    if (Object.values(values).some((value) => /[\r\n'\0]/.test(value)))
      throw Error('Use single-line paths without apostrophes.');
  }
  const config = { ...env, ...values };
  if (selected) config.PACK_CENTRAL_BIND = selected.join(',');
  const { origin, hosts, fingerprint, expires } = await serverSettings(config);
  entra(config, origin);
  const db = new pg.Client({
    connectionTimeoutMillis: 5000,
    ...(env.DATABASE_URL
      ? { connectionString: env.DATABASE_URL }
      : { host: '127.0.0.1', port: 55475, user: 'pack', database: 'pack', password: env.PACK_DB_PASSWORD }),
  });
  try {
    await db.connect();
    if (!(await db.query("SELECT has_database_privilege(current_database(),'CREATE') AS ok")).rows[0].ok)
      throw Error('The database user needs permission to create project schemas.');
    if (
      !readTeam() &&
      (!(await db.query("SELECT to_regclass('local_owner') AS owner")).rows[0].owner ||
        !(await db.query('SELECT 1 FROM local_owner')).rowCount)
    )
      throw Error('Claim the owner in standalone mode first.');
  } finally {
    await db.end();
  }
  console.log(
    'Verified TLS configuration, administrator and database for ' + origin + ' on ' + hosts.join(', '),
  );
  console.log('Certificate expires ' + expires + '\nSHA-256 fingerprint ' + fingerprint);
  if (checkOnly) return;
  if (rebind) {
    if (await yes('Save these addresses for the next restart?')) await saveAddresses(env, selected);
    return;
  }
  if (await yes('Enable central mode on the next start?')) {
    await saveAddresses(env, selected);
    const file = await open('.env', constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1) throw Error('Use a private regular .env file.');
      if (process.platform !== 'win32') await file.chmod(0o600);
      await file.writeFile(
        '\n' +
          Object.entries(values)
            .map(([key, value]) => key + "='" + value + "'")
            .join('\n') +
          '\n',
      );
    } finally {
      await file.close();
    }
    saved = true;
    console.log('Use Start QA Buddy to open the central dashboard.');
  }
}
