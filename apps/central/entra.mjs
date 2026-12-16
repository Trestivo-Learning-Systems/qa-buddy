import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { requireValid as check } from '../api/http.mjs';
import { cookie, uuid } from './identity.mjs';

const random = () => randomBytes(32).toString('base64url');
export function entra(env, origin, options = {}) {
  const { PACK_ENTRA_TENANT: tenant, PACK_ENTRA_CLIENT_ID: client, PACK_ENTRA_CLIENT_SECRET: secret } = env;
  if (!tenant && !client && !secret) return null;
  check(
    uuid(tenant) && uuid(client) && secret,
    'Configure the Entra tenant, application ID and client secret together.',
  );
  const issuer = 'https://login.microsoftonline.com/' + tenant + '/v2.0';
  const base = 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/';
  const redirect = origin + '/api/account/entra/callback';
  const keys =
    options.keys ||
    createRemoteJWKSet(new URL('https://login.microsoftonline.com/' + tenant + '/discovery/v2.0/keys'));
  const pending = new Map();
  function begin(res) {
    for (const [key, record] of pending) if (record.until < Date.now()) pending.delete(key);
    check(pending.size < 500, 'Too many pending sign-ins.', 429);
    const state = random(),
      nonce = random(),
      verifier = random(),
      binding = random();
    pending.set(state, { nonce, verifier, binding, until: Date.now() + 300000 });
    res.setHeader(
      'set-cookie',
      '__Host-qa-flow=' + binding + '; Path=/; Max-Age=300; Secure; HttpOnly; SameSite=Lax',
    );
    return (
      base +
      'authorize?' +
      new URLSearchParams({
        client_id: client,
        redirect_uri: redirect,
        response_type: 'code',
        scope: 'openid profile',
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      })
    );
  }
  async function complete(req, url) {
    const state = url.searchParams.get('state'),
      code = url.searchParams.get('code');
    const flow = pending.get(state);
    check(
      flow && flow.until > Date.now() && flow.binding === cookie(req, '__Host-qa-flow') && code,
      'Restart Microsoft sign-in.',
      401,
    );
    pending.delete(state);
    const result = await (options.fetch || fetch)(base + 'token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({
        client_id: client,
        client_secret: secret,
        code,
        redirect_uri: redirect,
        grant_type: 'authorization_code',
        code_verifier: flow.verifier,
      }),
    });
    check(result.ok, 'Microsoft sign-in failed.', 401);
    const { payload } = await jwtVerify((await result.json()).id_token, keys, {
      issuer,
      audience: client,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub', 'oid', 'tid', 'nonce'],
    });
    check(
      payload.tid === tenant && uuid(payload.oid) && payload.nonce === flow.nonce,
      'Microsoft sign-in failed.',
      401,
    );
    return payload.oid.toLowerCase();
  }
  return { begin, complete, tenant };
}
