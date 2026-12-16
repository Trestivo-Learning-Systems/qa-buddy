import { db } from './db.mjs';
import { requireValid } from './http.mjs';
import { keyOf, logEvent, maskStep } from './interventions.mjs';
import { lookup } from './sessions.mjs';
import { parse } from './planner.mjs';
import { visualDiscovery } from '../runner/discovery.mjs';
import { expand } from '../dashboard/library.js';
import { buildHandbook, measures } from './handbook.mjs';

const scans = new Set();
async function report(target) {
  const app = lookup(target).public;
  const { rows } = await db.query(
    'SELECT id,kind,recorded_at,payload FROM knowledge_events WHERE target=$1 ORDER BY id',
    [target],
  );
  const events = rows.map(({ id, kind, recorded_at, payload }) => ({
    ...payload,
    id,
    kind,
    at: recorded_at,
  }));
  const saved = await db.query(
    'SELECT name,jsonb_array_length(revisions) AS revision,revisions -> -1 AS plan FROM test_library WHERE target=$1',
    [target],
  );
  const runs = await db.query(
    "SELECT state FROM campaigns WHERE state->>'target'=$1 ORDER BY updated_at DESC",
    [target],
  );
  const workflows = new Map();
  function include(plan, name) {
    const script = plan.data ? expand(plan.script, plan.data) : plan.script;
    let cases;
    try {
      cases = parse(script, app);
    } catch {
      return;
    }
    for (const scenario of cases) {
      for (const lane of plan.mode === 'both' ? ['standard', 'adversarial'] : [plan.mode]) {
        if (lane === 'standard' && scenario.edge) continue;
        for (const role of plan.profiles?.length ? plan.profiles : [null]) {
          if (scenario.profile && scenario.profile !== role) continue;
          const project = role ? lane + ' · ' + role : lane;
          const flow = keyOf([scenario.steps.join(' | '), project]);
          const steps = scenario.steps.map(maskStep);
          if (!workflows.has(flow))
            workflows.set(flow, {
              flow,
              name,
              role: role || 'Guest',
              project,
              steps,
              expected: steps.filter((s) => /^(see|absent|available|status|image|ocr) /.test(s)),
              observations: [],
              configurations: [],
            });
          const configuration = [
            plan.execution,
            plan.testOptions?.browser,
            plan.testOptions?.network,
            plan.testOptions?.locale,
            plan.testOptions?.timezone,
            ...Object.keys(plan.testOptions?.checks || {}).filter((k) => plan.testOptions.checks[k]),
            plan.fixture && 'fixture ' + plan.fixture,
            plan.release?.environment,
          ]
            .filter(Boolean)
            .join(' · ');
          const item = workflows.get(flow);
          if (!item.configurations.includes(configuration)) item.configurations.push(configuration);
        }
      }
    }
  }
  for (const { plan, name, revision } of saved.rows) include(plan, name + ' · v' + revision);
  for (const { state } of runs.rows) include(state, state.name);
  const defaults = new Map(),
    rules = new Map(),
    defects = new Map();
  for (const event of events) {
    if (event.kind === 'default') defaults.set(event.scope, event);
    if (event.kind === 'revoke') defaults.delete(event.scope);
    if (event.kind === 'rule') rules.set(event.id, event);
    if (event.kind === 'retire') rules.delete(event.rule);
    if (event.kind === 'defect') defects.set(event.reference, event);
    if (event.kind === 'observed') workflows.get(event.flow)?.observations.push(event);
  }
  const result = {
    target,
    kind: app.kind,
    profiles: app.profiles?.map((p) => p.id) || [],
    remote: !!app.remote,
    scan: events.filter((e) => e.kind === 'scan').at(-1),
    workflows: [...workflows.values()],
    rules: [...rules.values()],
    defaults: [...defaults.values()],
    defects: [...defects.values()],
    events: events.filter((e) =>
      ['request', 'decision', 'reuse', 'auth', 'revoke', 'default', 'retire'].includes(e.kind),
    ),
    history: events.filter((e) => e.kind === 'checkpoint').slice(-20),
  };
  result.metrics = measures(result, events);
  result.sections = buildHandbook(result);
  return result;
}
export async function intelligence(input) {
  const { target, action = 'report' } = input;
  const app = lookup(target);
  if (action === 'report') return report(target);
  if (action === 'scan') {
    requireValid(
      app.kind === 'web' && !app.public.remote && input.sandbox === true,
      'Confirm a local web sandbox.',
    );
    requireValid(
      Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 20,
      'Choose 1–20 screens.',
    );
    requireValid(!scans.size, 'A discovery session is already running.', 409);
    scans.add(target);
    try {
      await logEvent(target, 'scan', await visualDiscovery(app.path, input.limit));
    } finally {
      scans.delete(target);
    }
    return report(target);
  }
  const current = await report(target);
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  requireValid(note.length <= 800, 'Use up to 800 characters.');
  if (action === 'rule') {
    requireValid(
      input.approved === true && note && current.workflows.some((w) => w.flow === input.flow),
      'Select a workflow and explicitly approve the business rule.',
    );
    await logEvent(target, 'rule', { flow: input.flow, note });
  } else if (action === 'retire') {
    requireValid(
      current.rules.some((r) => r.id === input.rule),
      'Choose an active rule.',
    );
    await logEvent(target, 'retire', { rule: input.rule });
  } else if (action === 'revoke') {
    requireValid(
      current.defaults.some((d) => d.scope === input.scope),
      'Choose an active default.',
    );
    await logEvent(target, 'revoke', { scope: input.scope });
  } else if (action === 'defect') {
    const reference = typeof input.reference === 'string' && input.reference.trim();
    requireValid(
      reference && reference.length <= 120 && ['caught', 'escaped'].includes(input.outcome),
      'Enter a unique defect reference and outcome.',
    );
    requireValid(
      input.outcome === 'escaped' ||
        current.workflows.some((w) => w.observations.some((o) => o.id === input.observation && !o.passed)),
      'Link a confirmed detection to an observed failure.',
    );
    await logEvent(target, 'defect', {
      reference,
      outcome: input.outcome,
      observation: input.outcome === 'caught' ? input.observation : null,
      note,
    });
  } else if (action === 'checkpoint') {
    await logEvent(target, 'checkpoint', { metrics: current.metrics });
  } else requireValid(false, 'Unknown knowledge action.');
  return report(target);
}
