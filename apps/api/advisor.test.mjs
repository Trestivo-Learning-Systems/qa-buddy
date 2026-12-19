import test from 'node:test';
import assert from 'node:assert/strict';
import { advise } from './advisor.mjs';

const input = {
  agent: 'Custom',
  question: 'What next?',
  context: 'available Cart',
  history: ['Check totals'],
};
test('assistant passes bounded context to provider and returns one suggestion', async () => {
  const reply = await advise(input, async (agent, prompt) => {
    assert.equal(agent, 'Custom');
    assert.match(prompt, /Check totals/);
    assert.match(prompt, /available Cart/);
    return JSON.stringify({ answer: 'Verify the cart', proposal: 'click Cart | see Total' });
  });
  assert.equal(reply.proposal, 'click Cart | see Total');
});
test('invalid or multi-scenario suggestions cannot be applied as a proposal', async () => {
  for (const proposal of ['click Save', 'fill Password = abc | see Done', 'see A\nsee B'])
    assert.equal(
      (await advise(input, async () => JSON.stringify({ answer: 'Try this', proposal }))).proposal,
      undefined,
    );
  await assert.rejects(advise({ ...input, question: '' }), /question/);
  await assert.rejects(advise({ ...input, agent: 'Local' }), /configured/);
});

test('reviewed exits never reach a provider, including nested context and earlier turns', async () => {
  const step = 'as observer: verified-exit demo @id:Desk within 6s row 1';
  let calls = 0;
  const ask = async () => { calls++; return 'unexpected'; };
  for (const fields of [
    { context: JSON.stringify({ roles: ['observer'], script: 'see Desk\n' + step }) },
    { context: JSON.stringify({ pending: 'Confirm launch. ' + step }) },
    { context: JSON.stringify({ lastRound: { failedSteps: [step] } }) },
    { history: ['previous', step] },
    { question: 'Explain ' + step.toUpperCase() },
  ]) await assert.rejects(advise({ ...input, ...fields }, ask), /Local assistant/);
  assert.equal(calls, 0);
  const reply = await advise(input, async () => JSON.stringify({ answer: 'Try', proposal: step }));
  assert.equal(reply.proposal, undefined);
});

test('ordinary references to exit documentation remain shareable', async () => {
  const proposal = 'see Read the verified-exit guide';
  const reply = await advise({ ...input, context: JSON.stringify({ script: proposal }) },
    async () => JSON.stringify({ answer: 'Review documentation', proposal }));
  assert.equal(reply.proposal, proposal);
});
