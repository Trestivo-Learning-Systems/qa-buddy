import { fixturePolicy, withCampaignFixture, withFixture } from './fixtures.mjs';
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

test('failed fixture cleanup retains protected exit evidence and blocks resume', async () => {
  for (const authRequired of [false, true]) {
    const item = { fixture: 'managed', round: 1 };
    const warning = Object.assign(Error('Protected session may still be open.'), {
      authRequired, unresolved: true,
    });
    const tests = [{ title: 'row 1' }, { title: 'row 2', error: { message: warning.message } }];
    const scenarios = [{}, {}, {}];
    const actions = [];
    const result = await withCampaignFixture(item, async () => ({
      tests, scenarios, interruption: warning,
    }), async (_, body) => {
      actions.push(body.action);
      if (body.action === 'cleanup') throw Error('private fixture diagnostic');
      return Response.json({ ...body, ok: true });
    });
    assert.deepEqual(actions, ['setup', 'cleanup']);
    assert.equal(item.fixtureReceipt.cleaned, false);
    assert.equal(result.tests, tests);
    assert.equal(result.scenarios, scenarios);
    assert.equal(result.interruption.unresolved, true);
    assert.ok(!result.interruption.authRequired);
    assert.match(result.interruption.message, /Protected session.*Test data cleanup/);
    assert.ok(!result.interruption.message.includes('private fixture diagnostic'));
  }
});

test('cleanup failure blocks a completed campaign without erasing its rows', async () => {
  const item = { fixture: 'managed', round: 1 };
  const plan = { tests: [{ title: 'row 1' }], scenarios: [{}] };
  const result = await withCampaignFixture(item, async () => plan,
    async (_, body) => Response.json({ ...body, ok: body.action === 'setup' }));
  assert.equal(result.tests, plan.tests);
  assert.match(result.interruption.message, /Test data cleanup/);
  assert.equal(item.fixtureReceipt.cleaned, false);
});
