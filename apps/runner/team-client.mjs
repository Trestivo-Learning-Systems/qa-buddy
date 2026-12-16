// The only unverified handshake reads the public leaf certificate. No HTTP,
// cookies, pairing code or runner credential is sent until trust is established.
import { connect, checkServerIdentity } from 'node:tls';
import { isIP } from 'node:net';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';

export function teamOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + '/')
    throw Error('Enter the team HTTPS address without a path, credentials or query.');
  return url.origin;
}

export async function inspectTestCertificate(origin) {
  const url = new URL(teamOrigin(origin));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const socket = connect({
    host,
    port: Number(url.port || 443),
    servername: isIP(host) ? undefined : host,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: false,
  });
  try {
    await once(socket, 'secureConnect', { signal: AbortSignal.timeout(10000) });
    const peer = socket.getPeerCertificate();
    const leaf = new X509Certificate(peer.raw);
    if (
      checkServerIdentity(host, peer) ||
      !leaf.verify(leaf.publicKey) ||
      Date.now() < Date.parse(leaf.validFrom) ||
      Date.now() > Date.parse(leaf.validTo)
    )
      throw Error('Use a current self-signed test certificate for this exact server name.');
    const spki = createHash('sha256')
      .update(leaf.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64');
    return { fingerprint: leaf.fingerprint256, ca: leaf.toString(), spki };
  } finally {
    socket.destroy();
  }
}

export async function chooseServer(prompt, runner = false) {
  const value = (
    await prompt.question(
      runner ? 'Team HTTPS address (Enter for the existing tunnel connection): ' : 'Team HTTPS address: ',
    )
  ).trim();
  if (runner && !value) return {};
  const origin = teamOrigin(value);
  if (
    !/^y(es)?$/i.test(
      (
        await prompt.question(
          'Testing only: skip normal certificate trust for this self-signed server this session? [y/N] ',
        )
      ).trim(),
    )
  )
    return { origin };
  const certificate = await inspectTestCertificate(origin);
  console.log('SHA-256 for ' + origin + '\n' + certificate.fingerprint);
  if (
    !/^y(es)?$/i.test(
      (await prompt.question('Does this match the fingerprint from the server administrator? [y/N] ')).trim(),
    )
  )
    throw Error('Certificate not accepted.');
  return { origin, certificate };
}

export async function configureRunner(prompt) {
  if (process.env.PACK_RUNNER_SERVER) return teamOrigin(process.env.PACK_RUNNER_SERVER);
  const { origin, certificate } = await chooseServer(prompt, true);
  if (origin) process.env.PACK_RUNNER_SERVER = origin;
  if (certificate) process.env.PACK_RUNNER_TEST_FINGERPRINT = certificate.fingerprint;
  return origin;
}
