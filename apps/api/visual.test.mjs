import assert from 'node:assert/strict';
import test from 'node:test';

test('visual store only accepts safe identifiers', async () => {
  const { saveVisualCandidate } = await import('./visual.mjs');
  await assert.rejects(
    () =>
      saveVisualCandidate({
        campaignId: '../bad',
        round: 1,
        index: 0,
        caseId: 'case',
        png: Buffer.from('png'),
      }),
    /Invalid/,
  );
});

test('visual case IDs remain stable without exposing scenario text', async () => {
  const { visualCaseId } = await import('./visual.mjs');
  assert.equal(visualCaseId('Checkout | see Receipt'), visualCaseId('Checkout | see Receipt'));
  assert.notEqual(visualCaseId('Checkout | see Receipt'), visualCaseId('Checkout | see Error'));
  assert.match(visualCaseId('Checkout | see Receipt'), /^[a-f0-9]{32}$/);
});
