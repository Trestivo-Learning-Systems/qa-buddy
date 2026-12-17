import test from 'node:test';
import assert from 'node:assert/strict';
import { importDocument } from './documents.js';
import { learn, targets } from '../api/planner.mjs';

const read = (name, content) => importDocument(new File([content], name));

test('manual cases become editable Local scenarios', async () => {
  const docs = await read(
    'cart.CSV',
    '\uFEFFID,Steps,Expected Result\r\n1,"1. Click Add to cart\r\n2. Click Checkout","Hello, customer"\r\n2,,Coffee beans',
  );
  const plan = await learn({ docs, target: targets[0], agent: 'Local', source: 'docs', mode: 'standard' });
  assert.equal(plan.script, 'click Add to cart | click Checkout | see Hello, customer\nsee Coffee beans');
  assert.equal(plan.coverage.scenarios, 2);
});

test('TSV supports explicit assertions and text preserves bullets', async () => {
  assert.equal(await read('qa.tsv', 'Expected\tTest Steps\nAbsent Error\tReload'), 'reload | absent Error');
  for (const ext of ['md', 'markdown', 'txt'])
    assert.equal(await read('qa.' + ext, '- A\r\n- B'), '- A\n- B');
});

test('reject malformed and oversized documents without truncation', async () => {
  for (const content of [
    'a,b\nx,y',
    'Steps,Expected\nclick A,',
    'Steps,Expected\n"a,b',
    'Steps,Expected\na,b|c',
  ])
    await assert.rejects(read('a.csv', content));
  await assert.rejects(read('a.pdf', 'test'), /Choose/);
  await assert.rejects(read('a.txt', '  '), /empty/);
  await assert.rejects(read('a.txt', new Uint8Array([255])), /UTF-8/);
  await assert.rejects(read('a.txt', 'a'.repeat(16001)), /16,000/);
  await assert.rejects(read('a.csv', 'a'.repeat(1048577)), /1 MB/);
});

test('local planning preserves a JSON response assertion imported from TSV', async () => {
  const docs = await read('order.tsv', 'Steps\tExpected Result\napi GET /order\tjson /paid = true');
  const plan = await learn({ docs, target: targets[0], agent: 'Local', source: 'docs', mode: 'standard' });
  assert.equal(plan.script, 'api GET /order | json /paid = true');
});
