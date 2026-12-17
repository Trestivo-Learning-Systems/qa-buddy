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

test('a single changed pixel remains reviewable below the percentage display precision', async () => {
  const { comparePixels } = await import('./visual.mjs');
  const before = { width: 300, height: 300, data: Buffer.alloc(360000) };
  const after = { ...before, data: Buffer.from(before.data) };
  after.data[(300 * 10 + 4) * 4] = 255;
  const diff = comparePixels(before, after, Buffer.from('candidate'), 'baseline');
  assert.equal(diff.state, 'changed');
  assert.equal(diff.changedPixels, 1);
  assert.deepEqual(diff.bounds, { x: 4, y: 10, width: 1, height: 1 });
  assert.equal(comparePixels(before, before, Buffer.alloc(0), 'baseline').state, 'matched');
});
