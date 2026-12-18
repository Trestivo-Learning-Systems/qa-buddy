import { question, resolveQuestion } from './clarification.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { requireValid } from './http.mjs';
import { screenOf, verifyTransition } from './navigation.mjs';
import { checkStep } from '../runner/steps.mjs';

const clean = (s) =>
  typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 180 && !/[|{}\x00-\x1f]/.test(s);
const sensitive =
  /password|passcode|secret|token|one.time|\botp\b|sign.?in|log.?in|credential|authenticator|api.?key/i;
const forbidden =
  /delete|purge|destroy|dispense\b|release medication|send to|transmit|e-prescribe|charge|payment|checkout|print|export|approve|authorize/i;
const fingerprint = (s) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        s.windowToken,
        s.windowIdentity,
        s.backend,
        s.text,
        s.controls,
        s.truncated,
        s.partial,
        s.coverageReasons,
        s.taskStamp,
      ]),
    )
    .digest('hex');

export function beginTask({ goal, data, destination, expected, sandbox, rejection = false }) {
  requireValid(
    sandbox === true && typeof goal === 'string' && goal.trim() && goal.length <= 200,
    'Confirm a disposable sandbox and enter a task.',
  );
  requireValid(typeof data === 'string' && data.length <= 4000, 'Enter synthetic test fields.');
  const fields = new Map();
  for (const line of data.split(/\r?\n/).filter((line) => line.trim())) {
    const [key, ...rest] = line.split('=');
    const name = key.trim(),
      value = rest.join('=').trim();
    requireValid(
      clean(name) && !name.includes('=') && clean(value) && !sensitive.test(name) && !fields.has(name),
      'Use unique synthetic field names and values, one Field = value per line. Exclude credentials.',
    );
    fields.set(name, value);
  }
  requireValid(
    fields.size &&
      fields.size <= 18 &&
      clean(destination) &&
      clean(expected) &&
      expected !== destination &&
      typeof rejection === 'boolean',
    'Use up to 18 fields and provide a destination and a distinct expected result. Include a unique test reference when checking a record.',
  );
  return {
    goal,
    fields,
    destination,
    expected,
    rejection,
    history: [],
    used: new Set(),
    findings: [],
    pending: null,
  };
}

function candidates(snapshot, kind) {
  const controls = snapshot.controls
    .filter((c) => c.role === 'button' || c.role === 'input')
    .map((c) => ({
      role: c.role,
      name: c.name,
      controlType: c.controlType || c.role,
      selector: kind === 'windows' ? c.selector : c.name,
      enabled: kind === 'windows' ? c.enabled === true : c.enabled !== false,
    }));
  return controls.filter(
    (c) =>
      c.enabled &&
      clean(c.selector) &&
      !sensitive.test(c.name + ' ' + c.selector) &&
      !forbidden.test(c.name + ' ' + c.selector) &&
      (c.role !== 'input' || !c.selector.includes('=')) &&
      controls.filter((other) => other.selector === c.selector).length === 1,
  );
}

// A quoted application message is evidence. The model's explanation is only a hypothesis.
function classify(message, category) {
  if (
    /not found|does(?:n.t| not) exist|no matching|unknown (?:record|reference)|not in (?:the )?system/i.test(
      message,
    )
  )
    return 'Missing record';
  if (
    /unavailable|not available|insufficient|out of stock|no .{0,80}available|exceeds .{0,30}(?:limit|stock|quantity)|fully booked/i.test(
      message,
    )
  )
    return 'Availability constraint';
  if (/required|invalid|already exists|must be|cannot be blank/i.test(message)) return 'Validation';
  const categories = {
    missing: 'Missing record',
    unavailable: 'Availability constraint',
    validation: 'Validation',
    exception: 'Business exception',
    error: 'Possible defect',
  };
  return typeof category === 'string' && Object.hasOwn(categories, category)
    ? categories[category]
    : 'Needs review';
}

export async function advanceTask({
  task,
  driver,
  kind,
  observe,
  steps,
  interpret,
  approval,
  reply,
  interactive = false,
}) {
  requireValid(!task.pendingOutcome, 'Outcome unknown. Inspect before starting another task.');
  const pinned = kind === 'windows';
  const snapshot = await driver.snapshot(pinned);
  const screen = screenOf(snapshot, kind);
  const stamp = fingerprint(snapshot);
  const finish = (status, guidance) => ({ status, guidance, findings: task.findings });
  const block = (reason) => finish('blocked', reason);
  observe(snapshot);
  const ask = (reason, buttons = []) =>
    interactive
      ? { ...finish('clarification', reason), clarification: question(task, stamp, buttons) }
      : block(reason);
  // Only a complete enumeration with localized uncertainty can support supervised actions.
  const localized =
    screen.partial &&
    pinned &&
    ['uia2', 'uia3'].includes(screen.provider) &&
    snapshot.windowToken &&
    snapshot.windowIdentity &&
    Array.isArray(snapshot.coverageReasons) &&
    snapshot.coverageReasons.length === 1 &&
    snapshot.coverageReasons[0] === 'opaqueRegion';
  const choices = candidates(snapshot, kind).filter(({ selector }) => {
    if (!localized) return true;
    const matches = snapshot.controls.filter((c) => c.selector === selector);
    const target = matches[0];
    return (
      matches.length === 1 &&
      target.directTarget === true &&
      typeof target.automationId === 'string' &&
      !!target.automationId &&
      snapshot.controls.filter((c) => c.automationId === target.automationId).length === 1 &&
      selector === '@id:' + target.automationId
    );
  });
  // Receipts are random action IDs. The agent only echoes one while its UIA value still matches.
  const fills = pinned ? task.history.filter((h) => h.action === 'fill') : [];
  function unconfirmed(view, history) {
    const lastClick = task.history.findLastIndex((h) => h.action === 'click');
    return history.find((h) => {
      const matches = view.controls.filter((c) => c.selector === h.selector);
      if (h.windowToken !== view.windowToken || !matches.length)
        return task.history.indexOf(h) > lastClick;
      return matches.length !== 1 || matches[0].role !== 'input' || matches[0].fillReceipt !== h.id;
    });
  }
  const mismatch = (field, view) => {
    task.pending = null;
    const guidance = 'Could not confirm the retained value for ' + field + '. Check the field locally before continuing.';
    return interactive
      ? { ...finish('clarification', guidance), clarification: question(task, fingerprint(view), []) }
      : block(guidance);
  };
  const buttons = choices.filter((c) => c.role === 'button');
  // Revising an approval invalidates it before asking the planner for another proposal.
  if (task.pending && reply != null) {
    requireValid(
      !approval && reply.id === task.pending.id && reply.choice == null,
      'Review the current proposal before responding.',
    );
    task.question = {
      id: task.pending.id,
      stamp: task.pending.stamp,
      selectors: [],
      expires: task.pending.expires,
    };
    task.pending = null;
  }
  const { changed, selected, hint } = resolveQuestion(task, stamp, buttons, reply);
  if (approval && task.pending && stamp !== task.pending.stamp) task.pending = null;
  if (changed) return ask('Screen changed. Check the new screen and retry.');
  if (
    (screen.partial && (!localized || !choices.length)) ||
    screen.truncated ||
    screen.provider === 'legacy'
  )
    return ask('Incomplete screen. Review the application and retry when the controls are visible.');
  if (pinned && (!snapshot.windowToken || !snapshot.windowIdentity || !/^[a-f0-9]{64}$/i.test(snapshot.taskStamp)))
    return ask('Update the Windows runner and agent to verify supervised task controls.');
  const missing = unconfirmed(snapshot, fills);
  if (missing) return mismatch(missing.field, snapshot);
  for (const h of fills) task.used.add(h.field);
  if (steps.length > 22) return block('No room left for both outcome checks.');
  if (!task.history.length && snapshot.text?.includes(task.expected))
    return block('The expected record was already visible. Use a fresh synthetic reference.');
  let decision = task.pending;
  task.pending = null;
  if (decision || approval) {
    if (!decision || approval !== decision.id || decision.stamp !== stamp || Date.now() >= decision.expires)
      return block('Approval expired or the screen changed. No action taken.');
  } else {
    const retained = fills.filter((h) => h.windowToken === snapshot.windowToken &&
      snapshot.controls.some((c) => c.fillReceipt === h.id));
    const available = choices.filter((c) => !retained.some((h) => h.selector === c.selector));
    // A screenshot or OCR after entry could disclose the values even with a key-only prompt.
    const privateValues = fills.map((h) => task.fields.get(h.field));
    const modelControls = available.filter((c) =>
      !privateValues.some((value) => c.name?.includes(value) || c.selector.includes(value)));
    const image = selected || fills.length ? null : (await driver.screenshot()).toString('base64');
    let advice;
    try {
      advice = selected
        ? { action: 'click', selector: selected.selector, answer: 'Operator suggestion' }
        : await interpret({
            image,
            controls: modelControls,
            question: task.goal,
            task: {
              hint,
              ...(fills.length ? { controlsOnly: true, retained: retained.map((h) => h.field) } : {}),
              destination: task.destination,
              fields: [...task.fields.keys()].filter((key) => !task.used.has(key)),
              path: task.history.map((h) => h.label),
            },
          });
    } catch (error) {
      if (!error.visionUnavailable) throw error;
      return ask('Vision is unavailable. Choose a control to review or retry.', buttons);
    }
    if (fingerprint(await driver.snapshot(pinned)) !== stamp)
      return ask('Screen changed during planning. Review before continuing.');
    const quoted =
      advice.defect &&
      (snapshot.text?.includes(advice.defect) ||
        snapshot.controls.some((c) => c.role === 'text' && c.name?.includes(advice.defect)) ||
        advice.defectOcr);
    const complete = task.used.size === task.fields.size && task.history.at(-1)?.action === 'click';
    const expectedRejection =
      task.rejection &&
      complete &&
      (snapshot.text?.includes(task.expected) ||
        snapshot.controls.some((c) => c.role === 'text' && c.name?.includes(task.expected)));
    if (quoted) {
      const category = classify(advice.defect, advice.category);
      const reason =
        category +
        ' after ' +
        (task.history.at(-1)?.label || 'opening the application') +
        ' — “' +
        advice.defect +
        '”.';
      task.findings.push({
        afterStep: steps.length,
        observed: advice.defect,
        status: category,
        explanation: advice.answer,
        source: snapshot.text?.includes(advice.defect) ? 'screen text' : 'control or OCR',
      });
      if (
        !expectedRejection ||
        !(advice.defect.includes(task.expected) || task.expected.includes(advice.defect))
      )
        return finish(
          ['Possible defect', 'Needs review'].includes(category) ? 'needs review' : 'exception',
          reason + ' ' + advice.answer,
        );
    }
    if (advice.defect && !quoted)
      return block('The proposed error could not be matched to the screen. Inspect the application.');
    if (advice.action === 'verify' || expectedRejection) {
      if (!complete) return ask('The workflow is incomplete. Which required step is next?', buttons);
      for (const text of [task.destination, task.expected]) {
        const step = 'see ' + text;
        try {
          await driver.step(step);
          steps.push(step);
        } catch (error) {
          if (error.focusRequired || error.authRequired) throw error;
          steps.push(step);
          task.findings.push({
            afterStep: steps.length,
            expected: text,
            status: 'Check failed',
            observed: String(error.message).slice(0, 400),
          });
          return finish(
            'failed',
            'The runner could not verify “' + text + '”. Inspect the application and runner.',
          );
        }
      }
      const verified = await driver.snapshot(pinned);
      if (fingerprint(verified) !== stamp)
        return block('The result screen changed during verification. Inspect the record.');
      return finish(
        'passed',
        task.rejection
          ? 'The expected rejection appeared on the requested screen.'
          : 'Both destination and expected result were visible.',
      );
    }
    if (advice.action === 'fill' && retained.some((h) => h.field === advice.field || h.selector === advice.selector))
      return ask('That field was already verified locally. Choose the next action or stop to review.', buttons);
    const c = (selected ? available : modelControls).find((c) => c.selector === advice.selector);
    const fill = advice.action === 'fill';
    if (
      !c ||
      (fill
        ? c.role !== 'input' || !task.fields.has(advice.field) || task.used.has(advice.field)
        : advice.action !== 'click' || c.role !== 'button')
    )
      return ask('No verified next step. ' + advice.answer, buttons);
    const label = fill
      ? 'Fill ' + c.selector + ' from ' + advice.field
      : 'Click ' + c.name + ' (' + c.selector + ')';
    const step = fill ? 'fill ' + c.selector + ' = ' + task.fields.get(advice.field) : 'click ' + c.selector;
    checkStep(step, { kind });
    if (steps.length >= 22) return block('Task limit reached. Inspect before continuing.');
    if (task.history.some((h) => h.stamp === stamp && h.step === step))
      return ask('That action was already tried. Suggest a different step.');
    decision = {
      id: randomUUID(),
      expires: Date.now() + 300000,
      stamp,
      structure: screen.digest,
      selector: c.selector,
      windowToken: snapshot.windowToken,
      reason: advice.answer.slice(0, 400),
      action: advice.action,
      field: advice.field,
      label,
      step,
    };
    if (localized || !fill || ![c.name, c.selector].includes(advice.field)) {
      task.pending = decision;
      return { ...finish('approval', advice.answer), approval: decision.id, label };
    }
  }
  // A transport error or a lost window after dispatch cannot prove a click failed.
  if (pinned && decision.action === 'click')
    task.pendingOutcome = { destination: task.destination, expected: task.expected };
  try {
    await driver.step(decision.step, pinned ? { taskStamp: snapshot.taskStamp, receipt: decision.id } : undefined);
  } catch (error) {
    if (decision.action !== 'fill' || error.message !== 'Requested option is absent or disabled.')
      throw error;
    const observed =
      '“' + task.fields.get(decision.field) + '” is not an enabled choice for ' + decision.field + '.';
    task.findings.push({ afterStep: steps.length, status: 'Unavailable option', observed });
    return finish('exception', observed + ' No substitute was selected.');
  }
  steps.push(decision.step);
  task.history.push(decision);
  let after = await driver.snapshot();
  if (pinned) after = await verifyTransition(driver, after);
  if (decision.action === 'fill') {
    if (pinned) {
      const missing = unconfirmed(after, [...fills, decision]);
      if (missing) return mismatch(missing.field, after);
    }
    task.used.add(decision.field);
  }
  observe(after, decision.step);
  delete task.pendingOutcome;
  return finish('running', decision.label);
}


// Evidence for the operator only. A visible reference is not a persistence receipt.
export function inspectOutcome(snapshot, outcome) {
  if (!snapshot.windowToken || snapshot.truncated || snapshot.partial)
    return 'Incomplete window evidence. Choose the result window again or verify independently.';
  const unique = (name) => snapshot.controls.filter((c) => c.name === name).length === 1;
  return unique(outcome.destination) && unique(outcome.expected)
    ? 'Destination and expected reference both visible. Verify persistence before starting another task.'
    : 'Result unconfirmed. Choose another owned window or verify independently. Do not resubmit.';
}
