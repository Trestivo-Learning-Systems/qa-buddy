import test from 'node:test';
import assert from 'node:assert/strict';
import { gapsFor } from './gaps.js';
import { localAnswer } from './advisor.js';

const context = { target: 'demo', mode: 'standard', kind: 'web' };
test('five highest priorities win, regardless of requirement order', () => {
  const docs = ['Home', 'Catalog', 'Help', 'Contact', 'Store hours', 'Settings', 'Verify refund total'].join(
    '\n',
  );
  const gaps = gapsFor({ ...context, docs, script: 'click Pay | see Thanks' });
  assert.equal(gaps.length, 5);
  assert.match(gaps[0].reason, /refund total/);
  assert.equal(gaps[1].key, 'duplicate');
  assert.equal(gaps[2].key, 'amount');
  assert.deepEqual(
    gaps.map((gap) => gap.score),
    [96, 94, 92, 76, 76],
  );
});
test('only latest same-target and same-role tests contribute, prioritizing omitted regressions', () => {
  const old = { target: 'demo', id: 1, revision: 1, script: 'see Old', data: {} };
  const library = [
    old,
    { ...old, revision: 2, script: 'see {{label}}', data: { label: 'New' } },
    { ...old, id: 2, target: 'other' },
    { ...old, id: 3, profiles: ['admin'] },
    { ...old, id: 4, script: 'edge: see Old' },
  ];
  const campaigns = [
    {
      target: 'demo',
      script: 'click Cart | see New',
      results: [{ failures: [{ title: 'click Cart | see New' }] }],
    },
  ];
  const results = gapsFor({ ...context, library, campaigns });
  assert.deepEqual(
    results.map((g) => g.proposal),
    ['click Cart | see New', 'see New'],
  );
  assert.equal(
    gapsFor({ ...context, script: 'click Cart|see New\nsee New', library, campaigns }).some(
      (g) => g.proposal,
    ),
    false,
  );
});
test('role omissions, data validation and refresh risks disappear after adding checks', () => {
  const plan = {
    ...context,
    profiles: ['manager', 'reader'],
    script: 'as manager: fill Name = Demo | click Save | see Saved',
  };
  assert.deepEqual(
    gapsFor(plan).map((g) => g.key),
    ['role:reader', 'access', 'persist', 'validation'],
  );
  const script =
    plan.script +
    ' | reload | see Demo\nas reader: absent Manage team\nas manager: fill Name = ! | see Invalid';
  assert.deepEqual(gapsFor({ ...plan, script }), []);
});
test('local assistance uses pending steps and preserves user-proposed text for review', () => {
  assert.match(
    localAnswer('What is the current step?', { pending: { step: 'click Save' } }, []).answer,
    /click Save/,
  );
  assert.equal(localAnswer('Add: see Ready', context, []).proposal, 'see Ready');
});

test('advisor stays local before truncation and while editing a reviewed migration', async () => {
  const { localAdvisorOnly } = await import('./advisor.js');
  const step = 'as observer: verified-exit demo @id:Desk within 6s row 1';
  assert.equal(localAdvisorOnly({ script: 'see Desk' }), false);
  for (const context of [
    { script: 'see Desk\n'.repeat(1200) + step },
    { docs: step }, { pending: { step } }, { migration: [{}] }, { item: { migration: [{}] } },
    { result: { failures: [{ steps: [{ step }] }] } },
  ]) assert.equal(localAdvisorOnly(context), true);
});
