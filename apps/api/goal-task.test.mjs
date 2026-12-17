import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { openSession } from '../runner/engine.mjs';
import { beginTask, advanceTask } from './goal-task.mjs';
import { exploreGoal, sessionMap } from './navigation.mjs';

async function web(t, html) {
  const server = createServer((req, res) => res.end('<!doctype html>' + html)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const driver = await openSession({ kind: 'web', path: 'http://127.0.0.1:' + server.address().port + '/' });
  t.after(() => driver.close());
  return driver;
}

test('AI explores visible menus, returns from a dead end and omits tried and unsafe controls', async (t) => {
  const driver = await web(
    t,
    `
    <main><button role="menuitem" onclick="this.parentNode.hidden=true;other.hidden=false">Tools</button>
    <button role="tab" onclick="this.parentNode.hidden=true;target.hidden=false">Reports</button>
    <button role="menuitem">Delete record</button></main>
    <div hidden id="other"><button onclick="other.hidden=true;document.querySelector('main').hidden=false">Back</button></div>
    <div hidden id="target">Shipment history<button>Save</button></div>`,
  );
  const map = sessionMap('web');
  const options = {
    driver,
    goal: 'Find past shipments',
    kind: 'web',
    history: [],
    steps: [],
    observe: map.observe,
    interpret: async ({ route, controls, image }) => {
      assert.ok(image.startsWith('iVBOR'));
      assert(!controls.some((c) => /Save|Delete/.test(c.name)));
      if (route.path.length === 2) {
        assert.deepEqual(route.triedHere, ['Tools']);
        assert.deepEqual(
          controls.map((c) => c.name),
          ['Reports'],
        );
      }
      return {
        answer: 'Look for the history view',
        selector: ['Tools', 'Back', 'Reports'][route.path.length],
        evidence: route.path.length === 3 ? 'Shipment history' : '',
      };
    },
  };
  for (let n = 0; n < 3; n++) assert.equal((await exploreGoal(options)).more, true);
  assert.match((await exploreGoal(options)).guidance, /Possible destination/);
  assert.deepEqual(options.steps, ['click Tools', 'click Back', 'click Reports']);
  assert.equal(map.result.edges.length, 3);
  assert.deepEqual(map.result.screens.at(-1).journey, ['Reports']);
  assert(!JSON.stringify(map.result).includes('Look for the history'));
});

const input = {
  sandbox: true,
  goal: 'Create a patient, enter a prescription and verify the dispensing queue',
  data: 'Patient = QA Example\nReference = QA-RX-1701',
  destination: 'Dispensing queue',
  expected: 'QA-RX-1701 awaiting dispensing',
};
const fill = (field) => ({ action: 'fill', selector: field, field });
const click = (selector) => ({ action: 'click', selector });
function fixture(driver, config, decisions) {
  const task = beginTask(config);
  const steps = [];
  const next = (approval) =>
    advanceTask({
      task,
      driver,
      steps,
      approval,
      kind: 'web',
      observe: () => {},
      interpret: async (request) => {
        assert.equal(JSON.stringify(request.task).includes('QA-RX-1701'), false);
        return { answer: 'Test suggestion', ...decisions.shift() };
      },
    });
  return { task, steps, next };
}
test('synthetic workflow enters approved data on two forms and verifies the matching queue entry', async (t) => {
  const driver = await web(
    t,
    `
    <label>Patient<input id="patient"></label>
    <button onclick="if(patient.value==='QA Example') rx.hidden=false">Create patient</button>
    <div hidden id="rx"><label>Reference<input id="ref"></label>
    <button onclick="document.body.textContent='Dispensing queue '+ref.value+' awaiting dispensing'">Save prescription</button></div>`,
  );
  const { next, steps } = fixture(driver, input, [
    fill('Patient'),
    click('Create patient'),
    fill('Reference'),
    click('Save prescription'),
    { action: 'verify' },
  ]);
  for (let n = 0; n < 2; n++) {
    assert.equal((await next()).status, 'running');
    const ask = await next();
    assert.equal(ask.status, 'approval');
    assert.equal((await next(ask.approval)).status, 'running');
  }
  assert.equal((await next()).status, 'passed');
  assert.deepEqual(steps, [
    'fill Patient = QA Example',
    'click Create patient',
    'fill Reference = QA-RX-1701',
    'click Save prescription',
    'see Dispensing queue',
    'see QA-RX-1701 awaiting dispensing',
  ]);
});

function simulated() {
  const state = {
    text: 'Request',
    controls: [
      { name: 'Reference', role: 'input' },
      { name: 'Submit', role: 'button' },
      { name: 'Delete', role: 'button' },
    ],
  };
  const calls = [];
  return {
    state,
    calls,
    snapshot: async () => state,
    screenshot: async () => Buffer.from('test'),
    step: async (step) => {
      calls.push(step);
      if (step.startsWith('see ') && !state.text.includes(step.slice(4))) throw Error('Text missing');
    },
  };
}
const config = { ...input, data: 'Reference = QA-RX-1701' };
for (const [message, category] of [
  ['Subscription not found', 'Missing record'],
  ['Quantity not available', 'Availability constraint'],
  ['No refrigerated trucks available', 'Availability constraint'],
  ['Invalid vehicle type', 'Validation'],
  ['Internal application failure', 'Possible defect'],
])
  test('reports and stops on observed message — ' + message, async () => {
    const driver = simulated();
    driver.state.text = message;
    const { next } = fixture(driver, config, [{ ...click('Submit'), defect: message, category: 'error' }]);
    const result = await next();
    assert.equal(result.findings[0].status, category);
    assert.equal(result.findings[0].observed, message);
    assert.equal(driver.calls.length, 0);
  });
test('missing queue record fails even when the model requests verification', async () => {
  const driver = simulated();
  const { next } = fixture(driver, config, [fill('Reference'), click('Submit'), { action: 'verify' }]);
  await next();
  await next((await next()).approval);
  driver.state.text = 'Dispensing queue QA-RX-9999 awaiting dispensing';
  const result = await next();
  assert.equal(result.status, 'failed');
  assert.equal(result.findings[0].expected, input.expected);
});
test('expected business rejection passes only with independent screen and message checks', async () => {
  const driver = simulated();
  const expected = 'Subscription not found';
  const { next } = fixture(driver, { ...config, destination: 'Request', expected, rejection: true }, [
    fill('Reference'),
    click('Submit'),
    { action: 'stop', defect: expected },
  ]);
  await next();
  await next((await next()).approval);
  driver.state.text = 'Request ' + expected;
  assert.equal((await next()).status, 'passed');
  assert.deepEqual(driver.calls.slice(-2), ['see Request', 'see Subscription not found']);
});
test('blocks stale approvals, invented fields, invented errors, unsafe buttons and step injection', async () => {
  assert.throws(() => beginTask({ ...config, data: 'Reference=QA | click Submit' }));
  assert.throws(() => beginTask({ ...config, sandbox: false }));
  for (const suggestion of [
    click('Delete'),
    { ...fill('Reference'), field: 'invented' },
    { ...click('Submit'), defect: 'An invented error' },
    { action: 'verify' },
  ]) {
    const driver = simulated();
    assert.equal((await fixture(driver, config, [suggestion]).next()).status, 'blocked');
    assert.equal(driver.calls.length, 0);
  }
  const driver = simulated();
  const { next } = fixture(driver, config, [click('Submit')]);
  const pending = await next();
  driver.state.text = 'Different record';
  assert.equal((await next(pending.approval)).status, 'blocked');
  assert.equal(driver.calls.length, 0);
});

test('missing dropdown value reports the unavailable option without selecting a substitute', async (t) => {
  const driver = await web(t, '<label>Vehicle type<select><option>Flatbed</option></select></label>');
  const { next, steps } = fixture(driver, { ...config, data: 'Vehicle type = Refrigerated' }, [
    fill('Vehicle type'),
  ]);
  const result = await next();
  assert.equal(result.status, 'exception');
  assert.match(result.findings[0].observed, /Refrigerated.*Vehicle type/);
  assert.deepEqual(steps, []);
});

test('dashboard clarification retains the task, validates suggestions and still asks for click approval', async () => {
  const driver = simulated();
  const task = beginTask(config);
  const steps = [];
  const next = (reply, approval) =>
    advanceTask({
      task,
      driver,
      steps,
      approval,
      reply,
      kind: 'web',
      interactive: true,
      observe() {},
      interpret: async (input) =>
        input.task.hint
          ? { answer: 'Use reference', ...fill('Reference') }
          : { answer: 'Which step?', action: 'stop' },
    });
  const first = await next();
  assert.equal(first.status, 'clarification');
  assert.deepEqual(first.clarification.options, ['Submit']);
  assert.equal((await next({ id: first.clarification.id, hint: 'Fill Reference' })).status, 'running');
  assert.deepEqual(steps, ['fill Reference = QA-RX-1701']);
  const second = await next();
  const propose = await next({ id: second.clarification.id, choice: 0 });
  assert.equal(propose.status, 'approval');
  assert.equal(driver.calls.length, 1);
  assert.equal((await next(undefined, propose.approval)).status, 'running');
  assert.deepEqual(steps, ['fill Reference = QA-RX-1701', 'click Submit']);
});

test('navigation questions reject stale and replayed answers and never execute an unverified choice', async () => {
  const driver = simulated();
  driver.state.controls.push({ name: 'Reports', role: 'button' });
  const options = {
    route: {},
    driver,
    kind: 'web',
    goal: 'Find reports',
    steps: [],
    history: [],
    observe() {},
    interpret: async () => ({ answer: 'Unsure', evidence: 'Reports', selector: 'Reports' }),
  };
  const first = await exploreGoal(options);
  assert.deepEqual(first.clarification.options, ['Reports']);
  const reply = { id: first.clarification.id, choice: 0 };
  driver.state.text = 'Changed';
  const fresh = await exploreGoal({ ...options, reply });
  assert.match(fresh.guidance, /changed/);
  await assert.rejects(exploreGoal({ ...options, reply }), /expired/);
  assert.deepEqual(driver.calls, []);
  const current = { id: fresh.clarification.id, choice: 0 };
  await exploreGoal({ ...options, reply: current });
  assert.deepEqual(driver.calls, ['click Reports']);
  await assert.rejects(exploreGoal({ ...options, reply: current }), /expired/);
});

test('hidden panels do not truncate the visible browser inventory', async (t) => {
  const driver = await web(
    t,
    '<button>Reports</button><div hidden>' + '<button>Hidden</button>'.repeat(121) + '</div>',
  );
  assert.equal((await driver.snapshot()).truncated, false);
});
