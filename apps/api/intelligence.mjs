import { qualitySignal, qualityLinks, qualityCoverage } from './quality-signals.mjs';
import { pageStatus, publish } from './confluence.mjs';
import { sessionMap, combineMaps } from './navigation.mjs';
import { db } from './db.mjs';
import { requireValid } from './http.mjs';
import { keyOf, logEvent, maskStep } from './interventions.mjs';
import { lookup, openingSession, discoveryControl } from './sessions.mjs';
import { randomUUID } from 'node:crypto';
import { parseWorkflow } from './workflow-parser.mjs';
import { visualDiscovery } from '../runner/discovery.mjs';
import { expand } from '../dashboard/library.js';
import { buildHandbook, measures } from './handbook.mjs';

const scans = new Set();
const previews = new Map();

// Only server-observed evidence can be accepted. The client submits a short-lived
// receipt, never a replacement map. Closing the session precedes preview creation.
export async function previewWindowsMap(target, map, diagnostic) {
  const current = (await report(target)).scan?.screens || [];
  const opening = map.screens[0];
  const previous = current.filter((screen) => screen.journey?.length === 0).at(-1);
  const match = current.find((screen) => screen.digest === opening.digest);
  const ids = (screen) => new Set(screen?.controls.map((c) => c.automationId).filter(Boolean));
  const old = ids(previous),
    next = ids(opening);
  const drift =
    !match && previous
      ? {
          removed: [...old].filter((id) => !next.has(id)),
          added: [...next].filter((id) => !old.has(id)),
        }
      : null;
  const receipt = randomUUID();
  if (previews.size >= 50) previews.delete(previews.keys().next().value);
  previews.set(receipt, { target, map });
  setTimeout(() => previews.delete(receipt), 300000).unref();
  return { receipt, map, diagnostic, drift, recognized: !!match && !opening.partial && !opening.truncated };
}
export async function report(target) {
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
  const retired = new Set(events.filter((e) => e.kind === 'retireScan').map((e) => e.scanId));
  const sessions = events.filter(
    (e) => e.kind === 'scan' && e.native && e.surface === app.kind && !retired.has(e.id),
  );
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
      cases = parseWorkflow(script, app);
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
              expected: steps.filter((s) => /^(verified-exit|exact-name|exact-button-text|exact-tab-selection|see|absent|available|status|json|image|ocr|outcome) /.test(s)),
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
    defects = new Map(),
    signalLinks = new Map();
  for (const event of events) {
    if (event.kind === 'default') defaults.set(event.scope, event);
    if (event.kind === 'revoke') defaults.delete(event.scope);
    if (event.kind === 'rule') rules.set(event.id, event);
    if (event.kind === 'retire') rules.delete(event.rule);
    if (event.kind === 'defect') defects.set(event.reference, event);
    if (event.kind === 'observed') workflows.get(event.flow)?.observations.push(event);
    if (event.kind === 'signalLink') signalLinks.set([event.source, event.reference, event.flow].join('\0'), event);
    if (event.kind === 'revokeSignalLink') signalLinks.delete([event.source, event.reference, event.flow].join('\0'));
  }
  const result = {
    target,
    kind: app.kind,
    profiles: app.profiles?.map((p) => p.id) || [],
    remote: !!app.remote,
    contributions: events.filter((e) => e.kind === 'contribution'),
    outcomes: app.outcomes || [],
    scan: events.filter((e) => e.kind === 'scan' && !e.native).at(-1),
    recorded: combineMaps(sessions),
    ...(app.kind === 'windows' ? { inventories: sessions.map(({ id, at }) => ({ id, at })) } : {}),
    workflows: [...workflows.values()],
    rules: [...rules.values()],
    defaults: [...defaults.values()],
    defects: [...defects.values()],
    signalHistory: events.filter((e) => ['signalLink', 'revokeSignalLink'].includes(e.kind)),
    events: events.filter((e) =>
      ['request', 'decision', 'reuse', 'auth', 'revoke', 'default', 'retire'].includes(e.kind),
    ),
    history: events.filter((e) => e.kind === 'checkpoint').slice(-20),
  };
  if (!result.scan) {
    result.scan = result.recorded;
    delete result.recorded;
  } else if (result.recorded) {
    result.scan = {
      ...result.scan,
      screens: [...result.scan.screens, ...result.recorded.screens],
      edges: [...result.scan.edges, ...result.recorded.edges],
      boundaries: [...result.scan.boundaries, ...result.recorded.boundaries],
      webCount: result.scan.screens.length,
    };
  }
  result.metrics = measures(result, events);
  const signals = [];
  const {
    rows: [journal],
  } = await db.query('SELECT journal FROM learning_journals WHERE target=$1', [target]);
  for (const r of journal?.journal.approved?.requirements || [])
    signals.push({ source: 'requirement', reference: r.id, note: r.requirement });
  for (const { state } of runs.rows)
    if (state.release?.commit)
      signals.push({ source: 'change', reference: state.release.commit, note: state.name });
  for (const defect of result.defects)
    signals.push({ source: 'defect', reference: defect.reference, note: defect.note || defect.reference });
  signals.push(...events.filter((e) => e.kind === 'signal'));
  result.signalLinks = [...signalLinks.values()];
  result.signals = qualityLinks(signals, result.workflows, result.signalLinks);
  result.coverage = qualityCoverage(signals, result.workflows, result.signalLinks);
  result.confluence = await pageStatus(db, target);
  result.sections = buildHandbook(result);
  return result;
}
export async function intelligence(input) {
  const { target, action = 'report' } = input;
  const app = lookup(target);
  if (action === 'report') return report(target);
  if (action === 'discovery') return discoveryControl(input);
  if (action === 'acceptScan' || action === 'discardScan') {
    const entry = previews.get(input.receipt);
    requireValid(entry && entry.target === target, 'Preview expired. Inspect again.', 409);
    if (action === 'acceptScan') requireValid(input.confirm === true, 'Review the inventory first.');
    previews.delete(input.receipt);
    if (action === 'acceptScan') await logEvent(target, 'scan', entry.map);
    return report(target);
  }
  if (action === 'retireScan') {
    requireValid(
      (await report(target)).inventories?.some((s) => s.id === input.scanId),
      'Unknown Windows inventory.',
    );
    await logEvent(target, 'retireScan', { scanId: input.scanId });
    return report(target);
  }
  if (action === 'inventory') {
    requireValid(input.sandbox === true, 'Confirm a disposable guest environment.');
    requireValid(!scans.size, 'A discovery session is already running.', 409);
    scans.add(target);
    try {
      const driver = await openingSession(target, input.discoveryId);
      const map = sessionMap(app.kind);
      const windows = app.kind === 'windows';
      let snapshot, closed;
      try {
        snapshot = await driver.snapshot(windows);
        map.observe(snapshot);
      } finally {
        closed = await driver.close();
      }
      if (windows) {
        requireValid(
          closed?.cleanup === 'closed' && snapshot.windowIdentity,
          'Windows cleanup or identity unverified. Update the runner.',
        );
        const { backend, candidates, elapsedMs } = snapshot;
        return {
          preview: await previewWindowsMap(target, map.result, {
            backend,
            candidates,
            elapsedMs,
            cleanup: closed.cleanup,
          }),
        };
      }
      await logEvent(target, 'scan', map.result);
    } finally {
      scans.delete(target);
    }
    return report(target);
  }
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
  if (action === 'publish') {
    requireValid(input.confirm === true, 'Review the handbook before publishing.');
    await publish(db, target, report);
  } else if (action === 'sync') {
    requireValid(
      current.confluence?.page && typeof input.enabled === 'boolean',
      'Publish the handbook first.',
    );
    await db.query('UPDATE handbook_pages SET auto_sync=$2 WHERE target=$1', [target, input.enabled]);
  } else if (action === 'signal') {
    await logEvent(target, 'signal', qualitySignal(input));
  } else if (action === 'confirmSignal') {
    const source = typeof input.source === 'string' ? input.source : '';
    const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
    const flow = typeof input.flow === 'string' ? input.flow : '';
    requireValid(
      current.signals.some((signal) => signal.source === source && signal.reference === reference) &&
        current.workflows.some((workflow) => workflow.flow === flow),
      'Choose a known risk and workflow before confirming traceability.',
    );
    await logEvent(target, 'signalLink', { source, reference, flow, confirmed: true });
  } else if (action === 'revokeSignal') {
    const source = typeof input.source === 'string' ? input.source : '';
    const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
    const flow = typeof input.flow === 'string' ? input.flow : '';
    requireValid(
      current.signalLinks.some(
        (link) => link.source === source && link.reference === reference && link.flow === flow,
      ),
      'Choose an active traceability link to revoke.',
    );
    // Retaining this event preserves the original approval and its correction in the audit history.
    await logEvent(target, 'revokeSignalLink', { source, reference, flow });
  } else if (action === 'contribute') {
    const author = typeof input.author === 'string' && input.author.trim();
    requireValid(
      note &&
        author &&
        author.length <= 80 &&
        (!input.flow || current.workflows.some((w) => w.flow === input.flow)),
      'Enter your name, a note and a valid scope.',
    );
    await logEvent(target, 'contribution', { author, note, flow: input.flow || null });
  } else if (action === 'rule') {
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
