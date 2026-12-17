import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreGoal } from './navigation.mjs';

const target = {
  name: 'Reports', automationId: 'reports', selector: '@id:reports',
  role: 'button', enabled: true, controlType: 'MenuItem',
};
function view(count, partial = false) {
  const controls = Array.from({ length: count - 1 }, () => ({ role: 'text', name: 'Label' }));
  controls.push(target);
  return {
    controls: controls.slice(0, 200), text: 'Home', backend: 'uia3',
    windowToken: '1', windowIdentity: 'a'.repeat(64), partial, truncated: count > 200,
    coverageReasons: [...(count > 200 ? ['inventoryLimit'] : []), ...(partial ? ['opaqueRegion'] : [])],
    ...(count > 200 || partial ? { navigation: [target], navigationStamp: 'b'.repeat(64) } : {}),
  };
}

async function explore(initial, live = initial) {
  const clicks = [];
  let scans = 0, prompt;
  const result = await exploreGoal({
    driver: {
      snapshot: async () => clicks.length ? { ...view(1), text: 'Reports' } : scans++ ? live : initial,
      screenshot: async () => Buffer.from('image'),
      step: async (...args) => clicks.push(args),
    },
    kind: 'windows', goal: 'Find reports', history: [], steps: [], observe() {},
    interpret: async input => {
      prompt = input;
      return { answer: 'Try reports', selector: target.selector };
    },
  });
  return { clicks, prompt, result };
}

for (const [count, partial] of [[199, false], [200, false], [201, false], [201, true], [199, true]]) {
  test('Windows exploration verifies the last of ' + count + ' controls, partial=' + partial, async () => {
    const initial = view(count, partial);
    const { clicks, prompt, result } = await explore(initial);
    assert.equal(prompt.route.reviewOnly, false);
    assert.deepEqual(prompt.controls, [target]);
    assert.deepEqual(clicks, [['click @id:reports', initial.navigationStamp ?
      { navigationStamp: initial.navigationStamp } : undefined]]);
    assert.equal(result.more, true);
    if (partial) assert.match(result.guidance, /incomplete accessibility/);
    if (count > 200) assert.match(result.guidance, /200 controls/);
  });
}

test('unverified, ambiguous, unsafe or stale Windows targets cannot be clicked', async () => {
  const base = view(201, true);
  for (const change of [
    { navigationStamp: undefined }, { navigation: [target, target] }, { navigation: [] },
    { navigation: [{ ...target, enabled: false }] }, { navigation: [{ ...target, name: 'Save' }] },
    { coverageReasons: ['opaqueRegion', 'inventoryLimit', 'depthLimit'] },
    { coverageReasons: ['opaqueRegion', 'inventoryLimit', 'foreignTree'] },
  ]) {
    const { clicks, prompt } = await explore({ ...base, ...change });
    assert.equal(prompt.route.reviewOnly, true);
    assert.deepEqual(clicks, []);
  }
  for (const change of [{ windowToken: '2' }, { navigationStamp: 'c'.repeat(64) }, { navigation: [] }]) {
    const { clicks, result } = await explore(base, { ...base, ...change });
    assert.deepEqual(clicks, []);
    assert.match(result.guidance, /changed/);
  }
});
