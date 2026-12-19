import assert from 'node:assert/strict';
import test from 'node:test';
import { hasExitStep, requirementLines } from '../runner/step-syntax.mjs';
import { parse, parseWorkflow } from './workflow-parser.mjs';

test('workflow history retains all scenarios when tab execution is unavailable', () => {
  const tab = 'exact-tab-selection @scope:Main/Workspace = Project list';
  const button = 'exact-button-text @id:Export = Print';
  const script = button + '\nas reader: edge: ' + tab;
  for (const app of [{ kind: 'windows', backend: 'uia2' }, { kind: 'windows', remote: true }]) {
    assert.throws(() => parse(script, app), /UIA3/);
    assert.deepEqual(parseWorkflow(script, app), [
      { steps: [button], edge: false, profile: undefined },
      { steps: [tab], edge: true, profile: 'reader' },
    ]);
    assert.throws(() => parseWorkflow(tab + ' | click Export', app), /Line 1/);
  }
  assert.throws(() => parseWorkflow(tab, { kind: 'web' }), /Line 1/);
});

test('UIA2 tab plans require review even before a different final assertion', () => {
  const app = { kind: 'windows', backend: 'uia2' };
  for (const selector of ['@id:Workspace', '@scope:Main/Workspace']) {
    const script = 'exact-tab-selection ' + selector + ' = Project list | exact-name @id:Footer = Ready';
    assert.throws(() => parse(script, app), /UIA2.*UIA3/);
    assert.throws(() => parse(script, { kind: 'windows', remote: true }), /unknown.*UIA3/);
    assert.equal(parse(script, { ...app, backend: 'uia3' })[0].steps.length, 2);
  }
  assert.equal(parse('exact-button-text @id:Export = Print', app)[0].steps.length, 1);
});

test('standard plans retain and validate edge scenarios without requiring their backend', () => {
  const tab = 'exact-tab-selection @id:Sections = Quarterly';
  const button = 'exact-button-text @id:Export = Print';
  const script = button + '\nas reader: EDGE: ' + tab + ' | ' + button;
  for (const app of [{ kind: 'windows', backend: 'uia2' }, { kind: 'windows', remote: true }]) {
    assert.deepEqual(parse(script, app, 'standard'), parseWorkflow(script, app));
    for (const mode of ['adversarial', 'both']) assert.throws(() => parse(script, app, mode), /UIA3/);
    assert.throws(() => parse(tab + '\nedge: ' + button, app, 'standard'), /UIA3/);
    assert.throws(() => parse(script + ' | click Export', app, 'standard'), /Line 2/);
  }
});

test('standard planning distinguishes edge-prefixed prose from Windows actions before a tab check', () => {
  const app = { kind: 'windows', backend: 'uia2' };
  const tab = 'exact-tab-selection @id:Pages = Stock';
  const lines = requirementLines([
    '  - edge: Review inventory | ' + tab,
    'as reader: edge: shortcut F4 -> Inventory | ' + tab,
  ].join('\n'), app.kind);
  assert.deepEqual(parseWorkflow(lines.join('\n'), app), [
    { steps: ['see edge: Review inventory', tab], edge: false, profile: undefined },
    { steps: ['shortcut F4 -> Inventory', tab], edge: true, profile: 'reader' },
  ]);
  assert.throws(() => parse(lines.join('\n'), app, 'standard'), /UIA2.*UIA3/);
  assert.equal(parse(lines[1], app, 'standard')[0].edge, true);
});

test('verified exits require a dedicated scenario, mapped app and existing profile', () => {
  const app = { kind: 'windows', target: 'app:lab', profiles: [{ id: 'reader', method: 'existing' }] };
  const step = 'verified-exit lab @id:GalleryRoot within 8s row 1';
  const line = 'as reader: ' + step;
  assert.equal(parse(requirementLines(line, 'windows').join('\n'), app, 'standard')[0].profile, 'reader');
  for (const bad of [step, 'as reader: click Start | ' + step, line + ' | see End',
    line.replace('reader', 'guest'), line.replace('lab', 'other'), line.replace('8s', '31s'),
    line.replace('GalleryRoot', 'Password'), line.replace('row 1', 'row 0')])
    assert.throws(() => parse(bad, app, 'standard'));
  assert.throws(() => parse(line, { ...app, kind: 'web' }));
  assert.throws(() => parse(line, app, 'both'));
  assert.throws(() => parse(line + '\n' + line, app, 'standard'));
  assert.throws(() => parse(line + '\nsee Done', app, 'standard'));
});

test('provider planning distinguishes exit commands from ordinary assertion text', () => {
  const prose = 'see Read the verified-exit guide | absent verified-exit notice';
  assert.equal(hasExitStep(prose), false);
  assert.equal(hasExitStep(requirementLines('Read the verified-exit guide', 'windows').join('\n')), false);
  for (const prefix of ['as reader: ', 'see Ready | ', 'see Ready\n  as reader: edge: '])
    assert.equal(hasExitStep(prefix + 'verified-exit lab @id:Panel within 3s row 2'), true);
});
