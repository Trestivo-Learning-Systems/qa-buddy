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
