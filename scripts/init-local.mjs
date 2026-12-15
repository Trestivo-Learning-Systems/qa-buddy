// Generate installation-specific secrets only on the machine that runs the app.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import { parseEnv } from 'node:util';

const fd = openSync(
  '.env',
  constants.O_CREAT | constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW,
  0o600,
);
try {
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Use a private regular .env file.');
  if (process.platform !== 'win32') fchmodSync(fd, 0o600);
  const existing = parseEnv(readFileSync(fd, 'utf8'));
  const missing = ['PACK_DB_PASSWORD', 'PACK_AUTH_STATE_KEY'].filter(
    (name) => !existing[name] && !process.env[name],
  );
  for (const name of missing) {
    if (Object.hasOwn(existing, name)) throw Error('Remove the empty ' + name + ' assignment before setup.');
  }
  if (missing.length) {
    const lines = missing.map((name) => name + '=' + randomBytes(32).toString('hex'));
    writeSync(fd, (stat.size ? '\n' : '') + lines.join('\n') + '\n');
  }
  console.log(
    missing.length
      ? 'Created private local settings for ' + missing.join(', ')
      : 'Kept existing local settings.',
  );
} finally {
  closeSync(fd);
}
