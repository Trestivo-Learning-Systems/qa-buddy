import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { openSession } from '../runner/engine.mjs';
import { beginTask, advanceTask, inspectOutcome } from './goal-task.mjs';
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

test('Windows localized coverage requires a fresh approval and excludes uncertain controls', async () => {
  for (const backend of ['uia2', 'uia3']) {
    const target = { name: 'City', automationId: 'city', selector: '@id:city', role: 'input',
      enabled: true, directTarget: true, controlType: 'Edit' };
    const snapshot = { backend, windowToken: '1', windowIdentity: 'form', taskStamp: 'a'.repeat(64), partial: true,
      coverageReasons: ['opaqueRegion'], controls: [target,
        { ...target, name: 'Other', automationId: 'other', selector: '@id:other', directTarget: false }] };
    const actions = [];
    const args = {
      kind: 'windows', steps: [], observe() {},
      task: beginTask({ sandbox: true, goal: 'Add a location', data: 'City = Testville',
        destination: 'Locations', expected: 'Testville' }),
      driver: { snapshot: async () => snapshot, screenshot: async () => Buffer.from('test'),
        step: async (s, proof) => {
          assert.equal(proof.taskStamp, snapshot.taskStamp);
          actions.push(s);
          target.fillReceipt = proof.receipt;
        } },
      interpret: async ({ controls }) => {
        assert.deepEqual(controls.map((c) => c.selector), ['@id:city']);
        return { action: 'fill', field: 'City', selector: '@id:city', answer: 'Fill city' };
      },
    };
    for (const override of [
      { taskStamp: undefined }, { windowToken: undefined },
      { truncated: true }, { coverageReasons: ['opaqueRegion', 'depthLimit'] },
      { coverageReasons: ['foreignTree'] }, { coverageReasons: undefined }, { backend: 'legacy' },
      { controls: [{ ...target, directTarget: undefined }] }, { controls: [target, target] },
      { controls: [{ ...target, enabled: false }] }, { controls: [{ ...target, selector: 'City' }] },
    ]) {
      const blocked = await advanceTask({ ...args, driver: { snapshot: async () => ({ ...snapshot, ...override }) } });
      assert.equal(blocked.status, 'blocked');
    }
    const first = await advanceTask(args);
    assert.equal(first.status, 'approval');
    snapshot.windowToken = '2';
    assert.equal((await advanceTask({ ...args, approval: first.approval })).status, 'blocked');
    assert.deepEqual(actions, []);
    const second = await advanceTask(args);
    assert.equal((await advanceTask({ ...args, approval: second.approval })).status, 'running');
    assert.deepEqual(actions, ['fill @id:city = Testville']);
  }
});

test('Windows fill mismatches pause locally and a later change invalidates approval', async () => {
  const input = { name: 'City', role: 'input', enabled: true, directTarget: true, automationId: 'city', selector: '@id:city' };
  const save = { ...input, name: 'Save', role: 'button', automationId: 'save', selector: '@id:save' };
  const view = { backend: 'uia3', windowToken: '1', windowIdentity: 'form', partial: true,
    coverageReasons: ['opaqueRegion'], controls: [input, save], taskStamp: 'a'.repeat(64) };
  const task = beginTask({ sandbox: true, goal: 'Add a location', data: 'City = Testville',
    destination: 'Locations', expected: 'Added' });
  const steps = [];
  let receipt, plans = 0, images = 0;
  const run = (options = {}) => advanceTask({
    task, steps, kind: 'windows', interactive: true, observe() {},
    driver: {
      snapshot: async () => view,
      screenshot: async () => { images++; return Buffer.from('test'); },
      step: async (_, proof) => { receipt = proof.receipt; },
    },
    interpret: async (request) => {
      assert.doesNotMatch(JSON.stringify(request), /Testville/);
      if (++plans === 1) return { action: 'fill', selector: input.selector, field: 'City', answer: 'City' };
      assert.equal(request.image, null);
      assert.deepEqual(request.task.retained, ['City']);
      assert.deepEqual(request.task.fields, []);
      assert.deepEqual(request.controls.map((c) => c.selector), [save.selector]);
      if (plans === 2) return { action: 'fill', selector: input.selector, field: 'City', answer: 'Repeat' };
      return { action: 'click', selector: save.selector, answer: 'Review save' };
    }, ...options,
  });
  const first = await run();
  const mismatch = await run({ approval: first.approval });
  assert.equal(mismatch.status, 'clarification');
  assert.match(mismatch.guidance, /retained value/);
  assert.doesNotMatch(JSON.stringify(mismatch), /Testville/);
  assert.equal(task.used.size, 0);
  input.fillReceipt = receipt;
  input.name = 'Testville';
  const answer = (state) => run({ reply: { id: state.clarification.id, hint: 'Check again' } });
  const refreshed = await answer(mismatch);
  assert.match(refreshed.guidance, /Screen changed/);
  const repeat = await answer(refreshed);
  assert.match(repeat.guidance, /already verified/);
  const review = await answer(repeat);
  assert.equal(review.status, 'approval');
  input.fillReceipt = 'wrong';
  const changed = await run({ approval: review.approval });
  assert.match(changed.guidance, /retained value/);
  assert.equal(task.pending, null);
  assert.equal(steps.length, 1);
  assert.equal(images, 1);
});

test('unconfirmed Windows clicks require fresh read-only evidence and never replay', async () => {
  const task = beginTask({ sandbox:true, goal:'Save', data:'City = Demo', destination:'Locations', expected:'QA-1' });
  const view = {backend:'uia3', windowToken:'1', windowIdentity:'form', taskStamp:'a'.repeat(64),
    controls:[{name:'Save',role:'button',selector:'@id:save',enabled:true,directTarget:true,automationId:'save'}]};
  let calls=0;
  const args={task,steps:[],kind:'windows',observe(){},driver:{
    snapshot:async()=>view,screenshot:async()=>Buffer.from('test'),
    step:async()=>{calls++; throw Error('Outcome unknown');}},
    interpret:async()=>({action:'click',selector:'@id:save',answer:'Review save'})};
  const proposal=await advanceTask(args);
  assert.equal(proposal.status,'approval');
  await assert.rejects(advanceTask({...args,approval:proposal.approval}),/Outcome unknown/);
  assert.ok(task.pendingOutcome);
  await assert.rejects(advanceTask({...args,approval:proposal.approval}), /Outcome unknown/);
  const after={windowToken:'2',controls:[{name:'Locations'},{name:'QA-10'}]};
  assert.match(inspectOutcome(after,task.pendingOutcome),/unconfirmed/);
  after.controls[1].name='QA-1';
  assert.match(inspectOutcome(after,task.pendingOutcome),/both visible/);
  assert.match(inspectOutcome({...after,truncated:true},task.pendingOutcome),/Incomplete/);
  assert.equal(calls,1);
});
