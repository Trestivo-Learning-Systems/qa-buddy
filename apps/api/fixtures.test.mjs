import { fixturePolicy, withFixture } from './fixtures.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
test('mutating loops need explicit data isolation', () => {
  const input = { limit: 2, script: 'as reviewer: edge: click Save | see Saved' };
  assert.throws(() => fixturePolicy(input), /disposable/);
  assert.throws(() => fixturePolicy({ ...input, fixture: 'managed' }, false), /Configure/);
  assert.equal(fixturePolicy({ ...input, fixture: 'disposable' }), 'disposable');
});
test('cleanup on interruption, one unique namespace per execution', async () => {
  const events = [],
    item = { fixture: 'managed', id: 'fixture', round: 1 };
  const post = async (url, body) => {
    events.push(body);
    return Response.json({ ...body, ok: true });
  };
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      withFixture(
        item,
        async ({ fixtureId }) => {
          assert.equal(fixtureId, events.at(-1).namespace);
          throw Error('paused');
        },
        post,
      ),
      /paused/,
    );
  assert.deepEqual(
    events.map((e) => e.action),
    ['setup', 'cleanup', 'setup', 'cleanup'],
  );
  assert.notEqual(events[0].namespace, events[2].namespace);
  assert.equal(item.fixtureReceipt.cleaned, true);
});
test('unconfirmed cleanup prevents a passing result', async () => {
  await assert.rejects(
    withFixture(
      { fixture: 'managed' },
      async () => [],
      async (_, body) => Response.json({ ...body, ok: body.action === 'setup' }),
    ),
    /cleanup/,
  );
});
