import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { supportService } from './support.mjs';

const env = {
  QA_BUDDY_SUPPORT_URL: 'https://support.example.test/api/qa-buddy',
  QA_BUDDY_SUPPORT_TOKEN: 'x'.repeat(24),
  PACK_AUTH_STATE_KEY: randomUUID(),
  QA_BUDDY_VERSION: '1.2.3',
};
const member = { name: 'person', role: 'tester' };
const png = 'data:image/png;base64,iVBORw0KGgo=';

test('support relay scopes opaque owners and does not expose its token', async () => {
  const requests = [];
  const service = supportService(env, async (url, options) => {
    requests.push({ url: String(url), ...options });
    return options.method === 'GET'
      ? Response.json({
          reports: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              title: 'Example',
              status: 'ready',
              createdAt: '2026-01-01T00:00:00Z',
              release: { version: '0.2.0-beta.4', url: 'https://untrusted.example/' },
            },
          ],
        })
      : Response.json({ id: JSON.parse(options.body).id });
  });
  const created = await service.create(member, { title: 'Example', description: 'Details', capture: png });
  const post = JSON.parse(requests[0].body);
  assert.equal(post.id, created.id);
  assert.match(post.owner, /^[a-f\d]{64}$/);
  assert.doesNotMatch(post.owner, /person|default/);
  let otherUrl;
  const otherProject = supportService(
    { ...env, QA_WORKER_SCHEMA: 'qb_0123456789abcdef0123456789abcdef' },
    async (url) => {
      otherUrl = String(url);
      return Response.json({ reports: [] });
    },
  );
  await otherProject.get(member);
  assert.notEqual(new URL(otherUrl).searchParams.get('owner'), post.owner);
  assert.equal(requests[0].headers.authorization, 'Bearer ' + env.QA_BUDDY_SUPPORT_TOKEN);
  assert.deepEqual(await service.get(member), {
    enabled: true,
    reports: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        title: 'Example',
        status: 'ready',
        createdAt: '2026-01-01T00:00:00Z',
        release: {
          version: '0.2.0-beta.4',
          url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.4',
        },
      },
    ],
  });
  assert.match(requests[1].url, /\/api\/qa-buddy\/status\?owner=[a-f\d]{64}$/);
});

test('support relay is disabled without both settings and rejects unsafe payloads', async () => {
  assert.deepEqual(await supportService({}).get(member), { enabled: false, reports: [] });
  assert.throws(() => supportService({ QA_BUDDY_SUPPORT_URL: 'https://support.example.test' }), /Configure/);
  const service = supportService(env, async () => Response.json({}));
  await assert.rejects(
    service.create(member, { title: 'x', description: 'y', capture: 'data:image/png;base64,AAAA' }),
    /Capture/,
  );
  await assert.rejects(
    service.create({ ...member, role: 'viewer' }, { title: 'x', description: 'y' }),
    /Tester/,
  );
});
