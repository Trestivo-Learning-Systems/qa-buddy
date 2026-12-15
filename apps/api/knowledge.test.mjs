import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coveragePreview, planSafety, settings, validatePlan } from './planner.mjs';

test('Both coverage requires an ordinary scenario for every selected role', () => {
  assert.throws(
    () => validatePlan('as reader: edge: absent Manage team', 'both', undefined, ['reader']),
    /standard scenario for reader/,
  );
  const coverage = coveragePreview(
    'as reader: see Home\nas reader: edge: absent Manage team',
    'both',
    undefined,
    ['reader'],
  );
  assert.equal(coverage.ready, true);
  assert.deepEqual(
    coverage.lanes.map(({ lane, planned }) => [lane, planned]),
    [
      ['standard', 1],
      ['adversarial', 2],
    ],
  );
});

test('plan safety identifies potential data changes without blocking review', () => {
  assert.equal(planSafety('see Cart').length, 0);
  assert.equal(planSafety('fill Card = 4111 | click Pay | see Approved').length, 2);
});

test('protected exploration cannot bypass the 2FA pause', () => {
  assert.throws(
    () =>
      settings({
        target: 'app:staff-demo',
        source: 'explore',
        agent: 'Local',
        mode: 'both',
        profiles: ['operator'],
      }),
    /Verify 2FA/,
  );
});

test('local knowledge journal requires review before approval', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qa-buddy-knowledge-'));
  const original = process.env.PACK_KNOWLEDGE_DIR;
  process.env.PACK_KNOWLEDGE_DIR = directory;
  const { approveKnowledge, getKnowledge, learnSystem } = await import(`./knowledge.mjs?test=${Date.now()}`);
  try {
    const input = {
      target: `http://127.0.0.1:${process.env.APP_PORT || 4173}/`,
      source: 'docs',
      agent: 'Local',
      mode: 'both',
      docs: 'Cart total must remain visible',
    };
    const learned = await learnSystem(input);
    assert.equal((await getKnowledge({ target: input.target })).approved, null);
    const result = await approveKnowledge({
      target: input.target,
      version: learned.version.id,
      plan: 'see Cart total must remain visible\nedge: absent Error',
    });
    assert.equal(result.approved.version, learned.version.id);
  } finally {
    if (original === undefined) delete process.env.PACK_KNOWLEDGE_DIR;
    else process.env.PACK_KNOWLEDGE_DIR = original;
    await rm(directory, { recursive: true, force: true });
  }
});
