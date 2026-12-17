import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { windowsDecision, sessionMap, combineMaps, navigateRoute } from './navigation.mjs';
import { authenticateMember, authorize } from './access.mjs';
import { qualityLinks, qualityCoverage } from './quality-signals.mjs';
import { sendPage } from './confluence.mjs';
import { interpretScreen } from './screen-advice.mjs';
import { checkOutcome } from './outcomes.mjs';
import { confirmStep, decisions, supervise } from './sessions.mjs';
import { validStep } from '../runner/steps.mjs';

const action = (name, automationId = name) => ({
  name,
  role: 'button',
  controlType: 'MenuItem',
  automationId,
  selector: name,
  enabled: true,
});
const start = {
  backend: 'uia2',
  windowIdentity: 'fixture',
  windowToken: '1',
  text: 'Home',
  controls: [
    action('Orders'),
    action('History'),
    { role: 'input', name: 'Secret sample' },
    { role: 'text', name: 'Private sample' },
  ],
};
const end = { backend: 'uia2', text: 'Order details', controls: [action('Back')] };
test('all four surfaces accumulate reusable guest routes without input, text or raw screenshot evidence', () => {
  for (const kind of ['web', 'macos', 'electron', 'windows']) {
    const map = sessionMap(kind);
    map.observe(start);
    map.observe(end, 'click Orders');
    map.observe(start, 'fill Search = Secret sample');
    const result = combineMaps([map.result, map.result]);
    assert.equal(result.screens.length, 2);
    assert.deepEqual(result.screens[1].journey, ['Orders']);
    assert.equal(result.edges.length, 1);
    assert.equal(result.reached, 1);
    assert.doesNotMatch(JSON.stringify(result), /sample/);
    assert.ok(result.boundaries.length);
  }
});
test('Windows choices require stable controls for reuse and fail closed on changed controls', async () => {
  let state = start;
  const called = [];
  const driver = { snapshot: async () => state, step: async (s) => called.push(s) };
  const pending = await windowsDecision(driver, 'choose Orders / History');
  assert.ok(pending.reusable);
  assert.equal((await windowsDecision(driver, 'click Missing')).reusable, true);
  assert.equal((await windowsDecision(driver, 'choose Orders / History', true)).reusable, false);
  await pending.perform(1);
  state = { ...start, controls: [action('Orders', 'changed'), action('History')] };
  await assert.rejects(pending.perform(0), /changed/);
  state = { ...start, controls: [action('Orders'), { ...action('History'), enabled: false }] };
  await assert.rejects(windowsDecision(driver, 'choose Orders / History'), /unavailable/);
  state = { ...start, controls: [action('Orders'), action('Delete')] };
  assert.equal((await windowsDecision(driver, 'choose Orders / Delete')).reusable, false);
  assert.deepEqual(called, ['click History']);
});
test('autonomous navigation only acts within the approved labels, aborts ambiguous selection and rechecks state', async () => {
  let state = start;
  const driver = {
    snapshot: async () => state,
    step: async () => {
      state = end;
    },
    screenshot: async () => Buffer.from('pixels'),
  };
  const options = {
    driver,
    observe: () => {},
    steps: [],
    kind: 'windows',
    goal: 'Order details',
    labels: ['Orders', 'History'],
  };
  assert.match(await navigateRoute(options), /Multiple/);
  await assert.rejects(navigateRoute({ ...options, labels: ['Delete'] }), /low-risk/);
  assert.match(
    await navigateRoute({ ...options, vision: true, interpret: async () => ({ selector: 'Unapproved' }) }),
    /Stopped/,
  );
  assert.equal(options.steps.length, 0);
  assert.match(
    await navigateRoute({ ...options, vision: true, interpret: async () => ({ selector: 'Orders' }) }),
    /found/,
  );
  assert.deepEqual(options.steps, ['click Orders']);
});
test('concurrent decisions remain independent and permission gates are optional', async () => {
  const a = confirmStep('first', 'see First', 'standard'),
    b = confirmStep('second', 'see Second', 'standard');
  const [p, q] = decisions();
  supervise({ token: q.token, approve: true });
  assert.equal(decisions()[0].campaign, 'first');
  supervise({ token: p.token, approve: true });
  await Promise.all([a, b]);
  assert.equal(authenticateMember(null).role, 'manager');
  assert.throws(() => authenticateMember([], ''), /sign-in/);
  assert.throws(
    () => authorize({ role: 'viewer' }, 'POST', '/api/intelligence', { action: 'contribute' }),
    /tester/,
  );
  assert.throws(
    () => authorize({ role: 'tester' }, 'POST', '/api/intelligence', { action: 'sync' }),
    /managers/,
  );
  authorize({ role: 'tester' }, 'POST', '/api/intelligence', { action: 'signal' });
});
test('Confluence sends escaped storage content, updates only linked versions, skips unchanged pages and rejects conflicts', async () => {
  const calls = [];
  const send = async (url, request) => {
    calls.push([url, request.method, JSON.parse(request.body)]);
    return Response.json({ id: '42', version: { number: calls.length } });
  };
  const config = { site: 'https://qa.atlassian.net', space: '9', authorization: 'test' };
  const data = {
    target: 'Demo',
    metrics: [],
    sections: [{ title: '<script>', columns: ['Note'], rows: [['<>']] }],
  };
  const first = await sendPage(config, null, data, send);
  await sendPage(config, first, data, send);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0][2].body.value, /<script>/);
  data.sections[0].rows.push(['updated']);
  await sendPage(config, first, data, send);
  assert.equal(calls[1][0], 'https://qa.atlassian.net/wiki/api/v2/pages/42');
  assert.equal(calls[1][1], 'PUT');
  assert.equal(calls[1][2].version.number, 2);
  await assert.rejects(
    sendPage(config, first, data, async () => new Response('', { status: 409 })),
    /conflict/,
  );
});
test('changed files and defects require an owner-confirmed workflow link before becoming coverage', () => {
  const rows = qualityLinks(
    [
      { source: 'change', reference: 'a', note: 'src/orders.js' },
      { source: 'defect', reference: 'b', note: 'missing invoice' },
    ],
    [{ flow: '1', name: 'Orders', steps: [], observations: [{ passed: true }] }],
  );
  assert.equal(rows[0].evidence, 'No matching workflow');
  assert.equal(rows[1].candidates[0].id, '1');
  assert.equal(rows[1].evidence, 'Needs owner confirmation');
  const confirmed = qualityLinks(
    [{ source: 'defect', reference: 'b', note: 'missing invoice' }],
    [{ flow: '1', name: 'Orders', steps: ['see Invoice'], observations: [{ passed: true, at: new Date().toISOString() }] }],
    [{ source: 'defect', reference: 'b', flow: '1' }],
  );
  assert.equal(confirmed[0].evidence, 'Confirmed passing check');
  const coverage = qualityCoverage([], [{ flow: '1', name: 'Orders', project: 'standard', observations: [] }], []);
  assert.equal(coverage[0].state, 'Unlinked risk');
  const stale = qualityCoverage(
    [],
    [{ flow: '1', name: 'Orders', project: 'standard', observations: [{ passed: true, at: '2026-01-01T00:00:00.000Z' }] }],
    [{ flow: '1' }],
    Date.parse('2026-02-01T00:00:01.000Z'),
  );
  assert.equal(stale[0].state, 'Stale');
});
test('direct image analysis needs no OCR binary and cannot suggest an unknown action. API checks are target scoped', async (t) => {
  let received,
    reads = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET')
      return res.end(JSON.stringify({ settled: req.url === '/verify?reference=QA-42' }));
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received = JSON.parse(raw);
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ answer: 'Inspect orders', selector: 'Other' }) } }],
      }),
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  process.env.PACK_VISION_URL = origin + '/vision';
  process.env.PACK_VISION_MODEL = 'demo';
  delete process.env.PACK_VISION_OCR;
  delete process.env.PACK_VISION_KEY;
  const result = await interpretScreen(
    { image: 'cG5n', controls: start.controls, question: 'Go to orders' },
    async () => {
      reads++;
      return 'words';
    },
  );
  assert.equal(reads, 0);
  assert.equal(result.selector, null);
  assert.equal(received.messages[0].content[1].image_url.url, 'data:image/png;base64,cG5n');
  const rules = [
    { type: 'api', name: 'paid', target: 'demo', url: origin + '/verify', field: 'settled', equals: true },
  ];
  assert.equal(validStep('outcome paid QA-42', { outcomes: rules }), true);
  assert.equal(validStep('outcome paid QA-42', { outcomes: [] }), false);
  await checkOutcome(rules, 'demo', 'outcome paid QA-42');
  await assert.rejects(checkOutcome(rules, 'other', 'outcome paid QA-42'), /approved/);
  await assert.rejects(checkOutcome(rules, 'demo', 'outcome paid QA-43'), /did not match/);
});
test(
  'PostgreSQL check is parameterized and read only',
  { skip: !process.env.PACK_TEST_DATABASE_URL },
  async () => {
    process.env.PACK_OUTCOME_TEST = process.env.PACK_TEST_DATABASE_URL;
    const rules = [
      {
        type: 'postgres',
        target: 'demo',
        name: 'paid',
        connectionEnv: 'PACK_OUTCOME_TEST',
        query: "SELECT $1::text='QA-42' AND current_setting('transaction_read_only')='on' AS ok",
      },
    ];
    await checkOutcome(rules, 'demo', 'outcome paid QA-42');
    await assert.rejects(checkOutcome(rules, 'demo', 'outcome paid QA-43'), /did not match/);
  },
);

test('Windows decisions pin one window, prefer IDs and avoid learning incomplete or unchanged outcomes', async () => {
  const stable = (name, id) => ({ ...action(name, id), selector: '@id:' + id });
  const view = {
    ...start,
    controls: [stable('Orders', 'orders'), stable('History', 'history')],
  };
  let current = view;
  const steps = [];
  const driver = { snapshot: async () => current, step: async (step) => steps.push(step) };
  const decision = await windowsDecision(driver, 'choose Orders / History');
  assert.deepEqual(decision.choices, ['@id:orders', '@id:history']);
  assert.equal(decision.reusable, true);
  current = { ...view, windowToken: '2' };
  await assert.rejects(decision.perform(0), /changed/);
  assert.deepEqual(steps, []);
  current = { ...view, partial: true };
  assert.equal((await windowsDecision(driver, 'choose Orders / History')).reusable, false);
  const map = sessionMap('windows');
  map.observe(view);
  map.observe({ ...view, text: 'Changed title' }, 'click Orders');
  map.observe(current, 'click @id:orders');
  assert.equal(map.result.edges.length, 0);
  assert.equal(map.result.screens.length, 2);
  assert.match(JSON.stringify(map.result.boundaries), /Partial coverage/);
  assert.throws(() => map.verify({ ...current, windowToken: '3' }), /changed/);
  assert.throws(() => authorize({ role: 'tester' }, 'POST', '/api/intelligence', { action: 'retireScan' }), /managers/);
});

test('explicit risk links survive missing keywords and stale evidence cannot turn green', () => {
  const signals = [{ source: 'requirement', reference: 'A', note: 'invoice' }];
  const links = [{ source: 'requirement', reference: 'A', flow: '1' }];
  const flow = { flow: '1', name: 'Checkout', steps: [], observations: [{ passed: true, at: '2020-01-01' }] };
  assert.equal(qualityLinks(signals, [flow], links)[0].evidence, 'Stale evidence');
  assert.equal(qualityCoverage(signals, [{ ...flow, observations: [{ passed: true }] }], links)[0].state,
    'No execution evidence');
});
