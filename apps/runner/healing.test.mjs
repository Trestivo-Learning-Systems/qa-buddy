import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAction } from './healing.mjs';

function candidate(id, visible = true, enabled = true) {
  return {
    evaluate: async () => ['https://example.test/', 'id', id, 'button'],
    isVisible: async () => visible,
    isEnabled: async () => enabled,
  };
}

function locator(...matches) {
  return {
    first() {
      return this;
    },
    or() {
      return this;
    },
    waitFor: async () => {},
    count: async () => matches.length,
    elementHandles: async () => matches,
  };
}

test('recovery requires a unique, enabled equivalent with the original fingerprint', async () => {
  const original = candidate('save');
  const first = {};
  assert.equal(await resolveAction(null, locator(original), 'Save', false, first), original);
  assert.match(first.observed, /^[a-f0-9]{64}$/);
  const expected = first.observed;
  const resolve = (label, matches, state) =>
    resolveAction(
      {
        getByRole: (_, { name }) => (name.test(label) ? locator(...matches) : locator()),
      },
      locator(),
      'Save',
      false,
      state,
    );
  const replay = { expected };
  const replacement = candidate('save');
  assert.equal(await resolve('Save changes', [replacement], replay), replacement);
  assert.equal(replay.healed, true);
  for (const matches of [
    [candidate('other')],
    [replacement, replacement],
    [candidate('save', false)],
    [candidate('save', true, false)],
  ]) {
    await assert.rejects(resolve('Save changes', matches, { expected }), /No unique/);
  }
  await assert.rejects(resolve('Delete', [replacement], { expected }), /No unique/);
  await assert.rejects(
    resolveAction(null, locator(candidate('other')), 'Save', false, { expected }),
    /identity changed/,
  );
});

test('duplicate exact controls do not teach a baseline or bypass strict fill selection', async () => {
  const matches = locator(candidate('a'), candidate('b'));
  const state = {};
  assert.equal(await resolveAction(null, matches, 'Name', true, state), matches);
  assert.deepEqual(state, {});
});
