import { configuredAddresses } from './addresses.mjs';
import { readFile } from 'node:fs/promises';
import { createSecureContext } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { requireValid as check } from '../api/http.mjs';
import { validStateKey } from '../api/setup-wizard.mjs';

export async function serverSettings(env) {
  const { PACK_CENTRAL_ORIGIN: origin, PACK_CENTRAL_CERT: cert, PACK_CENTRAL_KEY: key } = env;
  check(
    origin &&
      URL.canParse(origin) &&
      new URL(origin).protocol === 'https:' &&
      new URL(origin).origin === origin &&
      cert &&
      key,
    'Provide an HTTPS origin without a trailing slash, a certificate and its key.',
  );
  check(
    validStateKey(env.PACK_AUTH_STATE_KEY),
    'Prepare private installation settings before starting the server.',
  );
  const url = new URL(origin);
  const hosts = await configuredAddresses(env);
  const port = Number(url.port || 443);
  check(
    port > 0 && ![Number(env.APP_PORT || 4173), Number(env.DASHBOARD_PORT || 4175)].includes(port),
    'Choose an HTTPS port distinct from the demo and readiness ports.',
  );
  const tls = { cert: await readFile(cert), key: await readFile(key), minVersion: 'TLSv1.2' };
  createSecureContext(tls);
  const leaf = new X509Certificate(tls.cert);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  check(
    isIP(hostname) ? leaf.checkIP(hostname) : leaf.checkHost(hostname),
    'The certificate must cover the dashboard hostname.',
  );
  check(
    Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now(),
    'Check certificate validity dates.',
  );
  return { tls, origin, hosts, port, fingerprint: leaf.fingerprint256, expires: leaf.validTo };
}
