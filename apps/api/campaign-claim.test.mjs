import test from 'node:test';
import assert from 'node:assert/strict';
import { claimCampaign, deliveryResultIndex } from './campaign-claim.mjs';

test('reconciliation stays bound to its delivery even after a same-round resume', () => {
  const results = [
    { round: 1, runId: 'paused' },
    { round: 1, runId: 'delivered' },
    { round: 2, runId: 'later' },
  ];
  assert.equal(deliveryResultIndex(results, { round: 1 }), 1);
  results.push({ round: 1, runId: 'another' });
  assert.equal(deliveryResultIndex(results, { round: 1, runId: 'delivered' }), 1);
  for (const runId of ['missing', 'later'])
    assert.throws(() => deliveryResultIndex(results, { round: 1, runId }), { status: 409 });
});

const script = 'exact-tab-selection @id:Pages = Inventory';

function harness(status = 'waiting') {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const records = new Map(['first', 'other'].map(id => [id, { id, round: 2, status, mode: 'standard', target: 'desktop', script }]));
  let tail = Promise.resolve();
  let transactions = 0;
  const dependencies = {
    targets: ['desktop', 'second'],
    async read(id, client) {
      if (client) assert.ok(client.locked);
      return structuredClone(records.get(id));
    },
    async verifyTabPlan(target, plan, mode) {
      if (plan !== script) return;
      entered.resolve(target);
      assert.equal(mode, 'standard');
      await release.promise;
    },
    transaction(work) {
      transactions++;
      const result = tail.then(() => work({
        async query(sql) {
          assert.match(sql, /pg_advisory_xact_lock/);
          this.locked = true;
        },
      }));
      tail = result.catch(() => {});
      return result;
    },
  };
  function claim(id, action, input = { round: 2 }) {
    return claimCampaign(dependencies, id, action, input, (client, item) => {
      assert.ok(client.locked);
      if (!item) return 'created';
      item.status = action === 'stop' ? 'stopped' : 'testing';
      records.set(id, item);
      return item.status;
    });
  }
  return { claim, entered, release, records, transactions: () => transactions };
}

for (const action of ['ready', 'retest', 'resume']) {
  test(action + ' leaves other claims free and respects a concurrent stop', { timeout: 3000 }, async () => {
    const { claim, entered, release, transactions, records } = harness(
      action === 'resume' ? 'auth_required' : 'waiting',
    );
    const pending = claim('first', action);
    assert.equal(await entered.promise, 'desktop');
    assert.equal(transactions(), 0);
    assert.equal(await claim(undefined, undefined, { target: 'second', script: 'see Inventory' }), 'created');
    Object.assign(records.get('other'), { status: 'waiting', target: 'second', script: 'see Inventory' });
    assert.equal(await claim('other', 'retest'), 'testing');
    assert.equal(await claim('first', 'stop'), 'stopped');
    release.resolve();
    await assert.rejects(pending, { status: 409 });
    assert.equal(records.get('first').status, 'stopped');
  });
}

test('only the verified round, target, mode and script can be claimed', async () => {
  for (const change of [{ round: 3 }, { mode: 'both' }, { target: 'second' }, { script: 'see Orders' }]) {
    const { claim, entered, release, records } = harness();
    const pending = claim('first', 'retest');
    await entered.promise;
    Object.assign(records.get('first'), change);
    release.resolve();
    await assert.rejects(pending, { status: 409 });
    assert.equal(records.get('first').status, 'waiting');
  }
});

test('failed verification never opens a transaction', async () => {
  const { claim, entered, release, transactions } = harness();
  const pending = claim('first', 'retest');
  await entered.promise;
  release.reject(Error('Runner unavailable'));
  await assert.rejects(pending, /Runner unavailable/);
  assert.equal(transactions(), 0);
});

test('two verified retries can claim the waiting round only once', async () => {
  const { claim, entered, release, records } = harness();
  const first = claim('first', 'retest');
  const second = claim('first', 'retest');
  await entered.promise;
  release.resolve();
  const results = await Promise.allSettled([first, second]);
  assert.deepEqual(results.map(result => result.value ?? result.reason.status).sort(), [409, 'testing']);
  assert.equal(records.get('first').status, 'testing');
});
