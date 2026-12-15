import assert from 'node:assert/strict';
import test from 'node:test';
import { expand } from './library.js';
import { parse } from '../api/planner.mjs';

test('test data is literal, repeatable and preserves the runner namespace', () => {
  const template = 'fill Name = {{customer}}-{{caseId}} | see {{customer}}';
  const values = { customer: 'Coffee $&' };
  for (let i = 0; i < 2; i++)
    assert.equal(expand(template, values), 'fill Name = Coffee $&-{{caseId}} | see Coffee $&');
});

test('reject missing, unused, nested and step-injecting values', () => {
  for (const data of [
    {},
    null,
    [],
    { name: 'A', typo: 'B' },
    { name: '{{caseId}}' },
    { name: 'A | click Save' },
    { name: 'A\nsee B' },
    { name: 123 },
  ])
    assert.throws(() => expand('see {{name}}', data));
  assert.throws(() => expand('see {{caseId}}', { caseId: 'replace' }));
});

test('longer workflows remain bounded and must end with an assertion', () => {
  const actions = 'click Next | '.repeat(23);
  assert.equal(parse(actions + 'see Done')[0].steps.length, 24);
  assert.throws(() => parse(actions + 'click Next | see Done'));
  assert.throws(() => parse(actions + 'click Next'));
});
