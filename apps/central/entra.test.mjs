import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { entra } from './entra.mjs';

test('Entra authorization binds the browser, tenant, client, nonce and PKCE verifier', async () => {
  const tenant = randomUUID(),
    client = randomUUID(),
    oid = randomUUID();
  const env = {
    PACK_ENTRA_TENANT: tenant,
    PACK_ENTRA_CLIENT_ID: client,
    PACK_ENTRA_CLIENT_SECRET: randomUUID(),
  };
  const origin = 'https://qa.example.test';
  const pair = await generateKeyPair('RS256');
  let params, claims;
  const provider = entra(env, origin, {
    keys: pair.publicKey,
    async fetch(url, { body }) {
      assert.equal(url, 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token');
      assert.equal(body.get('redirect_uri'), origin + '/api/account/entra/callback');
      assert.equal(
        createHash('sha256').update(body.get('code_verifier')).digest('base64url'),
        params.get('code_challenge'),
      );
      const token = await new SignJWT({
        nonce: params.get('nonce'),
        oid,
        tid: tenant,
        sub: 'fixture',
        iss: 'https://login.microsoftonline.com/' + tenant + '/v2.0',
        aud: client,
        ...claims,
      })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(pair.privateKey);
      return Response.json({ id_token: token });
    },
  });
  for (claims of [
    {},
    { nonce: randomUUID() },
    { tid: randomUUID() },
    { aud: randomUUID() },
    { iss: origin },
  ]) {
    let cookie;
    params = new URL(
      provider.begin({
        setHeader: (k, value) => {
          cookie = value.split(';')[0];
        },
      }),
    ).searchParams;
    const callback = new URL(params.get('redirect_uri'));
    callback.searchParams.set('code', randomUUID());
    callback.searchParams.set('state', params.get('state'));
    await assert.rejects(provider.complete({ headers: {} }, callback));
    const complete = () => provider.complete({ headers: { cookie } }, callback);
    if (!Object.keys(claims).length) assert.equal(await complete(), oid);
    else await assert.rejects(complete());
    await assert.rejects(complete());
  }
  assert.equal(entra({}, origin), null);
  assert.throws(() => entra({ PACK_ENTRA_TENANT: 'common' }, origin));
});
