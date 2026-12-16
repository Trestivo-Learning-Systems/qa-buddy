import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';

export async function testCertificate(origin, base = join('data', 'central-tls')) {
  const url = new URL(origin);
  const name = url.hostname.replace(/^\[|\]$/g, '');
  if (url.origin !== origin || url.protocol !== 'https:' || (!isIP(name) && !/^[a-z0-9.-]+$/.test(name)))
    throw Error('Enter an exact HTTPS origin.');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(base, 'test-'));
  const key = join(directory, 'key.pem');
  const cert = join(directory, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '30',
        '-subj',
        '/CN=QA Buddy Test',
        '-addext',
        'subjectAltName=' + (isIP(name) ? 'IP:' : 'DNS:') + name,
        '-addext',
        'basicConstraints=critical,CA:FALSE',
        '-addext',
        'extendedKeyUsage=serverAuth',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore', timeout: 30000 },
    );
    await chmod(key, 0o600);
    return { directory, key, cert };
  } catch {
    await rm(directory, { recursive: true, force: true });
    throw Error(
      'Could not generate the test certificate. Install OpenSSL with -addext support or supply PEM files.',
    );
  }
}
