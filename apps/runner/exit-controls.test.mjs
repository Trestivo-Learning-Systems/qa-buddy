import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicProfiles } from './catalog.mjs';

test('reviewed workspace controls are bounded and private to the Windows runner', () => {
  const label = { id: 'Heading', role: 'Text', name: 'Catalog' };
  const button = { id: 'BrowseAction', role: 'Button', name: 'Browse' };
  const group = { id: 'Section', role: 'Group', name: 'Overview' };
  const profile = { id: 'reader', method: 'existing', verifyText: 'Synthetic reader' };
  const catalog = (exitControls, kind = 'windows') => ({
    kind, id: 'demo', profiles: [{ ...profile, exitControls }],
  });
  assert.deepEqual(publicProfiles(catalog([label, button])), [
    { id: 'reader', method: 'existing', label: 'reader' },
  ]);
  assert.deepEqual(publicProfiles(catalog([group, label, button])), [
    { id: 'reader', method: 'existing', label: 'reader' },
  ]);
  for (const invalid of [[{ ...group, role: 'Pane' }], [{ ...group, name: '' }], null, {}, [label, label], [{ ...label, role: 'Edit' }],
    [{ ...label, name: profile.verifyText }], [{ ...button, value: 'extra' }],
    Array.from({ length: 65 }, (_, i) => ({ ...label, id: 'heading' + i }))])
    assert.throws(() => publicProfiles(catalog(invalid)), /Review unique/);
  assert.throws(() => publicProfiles(catalog([label], 'macos')), /Unknown profile/);
  assert.throws(() => publicProfiles(catalog([label]), true), /Unknown profile/);
});
