import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readCases,
  parseSections,
  classify,
  batchText,
  batchPlans,
  planManifest,
  problem,
  restoreQueue,
  saveQueue,
} from './migration-cases.js';
import { learn, targets } from '../api/planner.mjs';

const read = async (name, text) => {
  const { cases } = await readCases(new File([text], name));
  classify(cases);
  return cases;
};

test('multiline manual actions and quoted outcomes draft valid Local scenarios', async () => {
  const cases = await read(
    'shop.csv',
    'Test Case ID,Title,Actions,Expected Outcome\n' +
      'QA-12,Search,"1. Enter ""Beans"" into Query\n2. Click on ""Search""","""Beans"" should be displayed"\n' +
      'QA-13,Cart,Click Add to cart,"Hello, customer"',
  );
  assert.equal(cases[0].id, 'QA-12');
  assert.equal(cases[0].title, 'Search');
  assert(cases.every((item) => item.status === 'Ready'));
  const docs = batchText('', cases);
  const plan = await learn({ docs, target: targets[0], agent: 'Local', source: 'docs', mode: 'standard' });
  assert.equal(
    plan.script,
    'fill Query = Beans | click Search | see Beans\nclick Add to cart | see Hello, customer',
  );
  assert.equal(plan.coverage.scenarios, 2);
});

test('labeled Markdown groups numbered steps, prerequisites and multiple cases', async () => {
  const cases = await read(
    'checkout.md',
    [
      '## Test Case: Checkout',
      'Preconditions: Cart contains coffee',
      'Steps:',
      '1. Click Checkout',
      '2. Click Continue',
      'Expected Result: Payment',
      'Title: Clear cart',
      'Steps: Reload',
      'Expected: "Error" is hidden',
    ].join('\n'),
  );
  assert.equal(cases.length, 2);
  assert.equal(cases[0].status, 'Review');
  assert.match(cases[0].issue, /prerequisites/);
  assert.equal(cases[0].script, 'click Checkout | click Continue | see Payment');
  assert.equal(cases[1].script, 'reload | absent Error');
  assert.equal(cases[1].status, 'Ready');
});

test('blank final TSV fields, ambiguous prose and unsupported steps stay out of ready batches', async () => {
  const cases = await read(
    'test.tsv',
    'Steps\tExpected\nOpen the drawer\tDone\nClick Pay\tIt should work\nClick Start\t',
  );
  assert.equal(cases.length, 3);
  assert(cases.every((item) => item.status === 'Review'));
  const plain = await read(
    'cases.txt',
    'Coffee beans\nclick Add to cart | see $13.75\nfill Password = example',
  );
  assert.deepEqual(
    plain.map((item) => item.status),
    ['Review', 'Ready', 'Review'],
  );
  assert.match(problem(plain[2].script), /sensitive/);
  assert.match(problem('click Done'), /assertion/);
  assert.match(problem('see A\nsee B'), /one scenario/);
  assert.match(problem('reload | '.repeat(24) + 'see A'), /24/);
});

test('mixed sheets report skipped sections, duplicate scripts and shared outcomes', () => {
  const { cases, warnings } = parseSections('team.xlsx', [
    { name: 'Notes', rows: [['Other']] },
    {
      name: 'QA',
      rows: [
        ['Steps', 'Expected'],
        ['Click A', 'Home'],
        ['Click A', 'Home'],
        ['Click B', 'Home'],
      ],
    },
  ]);
  assert.match(warnings[0], /Notes/);
  classify(cases);
  assert.deepEqual(
    cases.map((c) => c.status),
    ['Ready', 'Duplicate', 'Ready'],
  );
  assert.match(cases[2].related, /Same final check/);
  cases[0].staged = true;
  classify(cases);
  assert.deepEqual(
    cases.map((c) => c.status),
    ['Added', 'Duplicate', 'Ready'],
  );
});

test('a restored queue retains work in progress but never selections or unvalidated status', async () => {
  const cases = await read('test.txt', 'see A\nsee B\nsee C');
  cases[0].selected = true;
  cases[1].staged = true;
  cases[2].draft = 'see D';
  const restored = await restoreQueue(new File([saveQueue(cases)], 'queue.json'));
  classify(restored);
  assert.equal(restored[2].draft, 'see D');
  assert.deepEqual(
    restored.map((c) => c.status),
    ['Ready', 'Added', 'Review'],
  );
  assert(!restored.some((c) => c.selected));
  await assert.rejects(restoreQueue(new File(['{}'], 'test.json')), /migration JSON/);
  await assert.rejects(
    restoreQueue(new File([saveQueue([{ source: 'x', script: 5 }])], 'bad.json')),
    /Invalid/,
  );
});

test('limits apply to combined requirements and large imports fail without truncation', async () => {
  const cases = await read('one.txt', 'see A');
  assert.equal(batchText('see B', cases), 'see B\nsee A');
  assert.throws(() => batchText('see B\n'.repeat(16), cases), /16 scenarios/);
  assert.throws(() => batchText('B'.repeat(12000), cases), /12,000/);
  await assert.rejects(read('big.txt', 'see A\n'.repeat(1001)), /1,000/);
  await assert.rejects(read('old.doc', 'hello'), /supported/);
  await assert.rejects(read('large.pdf', new Uint8Array(10485761)), /10 MB/);
  await assert.rejects(read('broken.csv', 'Steps,Expected\n"unfinished,yes'), /quotes/);
});

test('ready cases are split into reviewable plans with a source-ID manifest', async () => {
  const cases = await read('bulk.csv', 'ID,Title,Steps,Expected\n' + Array.from({ length: 17 }, (_, i) => `C-${i + 1},Item ${i + 1},Click Add to cart,Item ${i + 1}`).join('\n'));
  const plans = batchPlans('', cases);
  assert.deepEqual(plans.map((plan) => plan.cases.length), [16, 1]);
  const manifest = planManifest('', cases);
  assert.equal(manifest.format, 'qa-buddy-migration-manifest-1');
  assert.equal(manifest.plans[0].sourceCases[0].id, 'C-1');
  assert.equal(manifest.plans[1].sourceCases[0].id, 'C-17');
});
