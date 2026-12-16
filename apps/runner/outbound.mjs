import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectTestCertificate, teamOrigin } from './team-client.mjs';

export async function connectRunner(env, app, run) {
  const origin = teamOrigin(env.PACK_RUNNER_SERVER);
  const token = env.PACK_RUNNER_TOKEN;
  if (!/^[0-9a-f]{64}$/.test(token))
    throw Error('Pair outbound runners with a new code or reuse a saved outbound connection.');
  const fingerprint = env.PACK_RUNNER_TEST_FINGERPRINT;
  const tls = { rejectUnauthorized: true, minVersion: 'TLSv1.2' };
  if (fingerprint) {
    const certificate = await inspectTestCertificate(origin);
    if (certificate.fingerprint !== fingerprint)
      throw Error('Test server fingerprint changed. Check with the administrator.');
    tls.ca = certificate.ca;
    tls.checkServerIdentity = (host, peer) =>
      checkServerIdentity(host, peer) ||
      (peer.fingerprint256 === fingerprint ? undefined : Error('Server certificate changed.'));
  }
  function post(path, payload) {
    return new Promise((resolve, reject) => {
      const req = request(
        origin + '/api/runner/' + path,
        {
          ...tls,
          agent: false,
          method: 'POST',
          signal: AbortSignal.timeout(30000),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('error', reject);
          res.on('data', (chunk) => {
            text += chunk;
            if (text.length > 65536) res.destroy(Error('Runner request is too large.'));
          });
          res.on('end', () => {
            try {
              if (res.statusCode !== 200) throw Error('Runner service returned HTTP ' + res.statusCode + '.');
              resolve(JSON.parse(text));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(payload));
    });
  }
  if (env.PACK_RUNNER_PAIR_CODE) {
    const result = await post('link', { id: app.id, kind: app.kind, code: env.PACK_RUNNER_PAIR_CODE });
    if (!result.accepted) throw Error('Pairing was rejected.');
    process.emit('qa-runner-paired');
    delete env.PACK_RUNNER_PAIR_CODE;
  }
  console.log('Outbound HTTPS runner started for ' + origin + '. Verify in Connections.');
  let reply = {},
    offline = false;
  for (;;) {
    let job;
    try {
      job = await post('poll', reply);
      if (offline) console.log('Runner reconnected.');
      offline = false;
    } catch (error) {
      if (!offline)
        console.warn(
          'Runner offline. Check the server, certificate and pairing. Retrying.',
          error.code || '',
        );
      offline = true;
      await delay(3000);
      continue;
    }
    reply = {};
    if (job.disconnected) {
      console.log('Runner disconnected by server.');
      return;
    }
    if (!job.id) continue;
    reply = { id: job.id, ...(await run(job.command)) };
  }
}
