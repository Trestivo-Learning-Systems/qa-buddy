import { hasExitContext } from '../runner/step-syntax.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { db, transaction } from './db.mjs';
import { requireValid as check } from './http.mjs';
import { lookup } from './sessions.mjs';
import { saveTest } from './library.mjs';
import { providers, policy, researcher, lookupSource } from './research.mjs';
import { eligibleModels, routeScreens, visionModels } from './model-routing.mjs';
import { interpretScreen } from './screen-advice.mjs';

const cache = new Map();
const localModel = () => visionModels()[0]?.local ?? true;
const defaults = () => ({
  mode: localModel() ? 'offline' : 'enterprise',
  automatic: true,
  escalate: true,
  cache: true,
  learn: true,
  attempts: 3,
  topics: [],
  vendor: '',
  general: false,
});
async function config(target, client = db) {
  const { rows } = await client.query('SELECT settings,documents FROM research_settings WHERE target=$1', [
    target,
  ]);
  if (!rows.length) return { settings: defaults(), documents: [] };
  return { settings: policy(rows[0].settings), documents: rows[0].documents };
}
async function latest(client, target, name) {
  return (
    await client.query(
      `SELECT id, jsonb_array_length(revisions) AS revision, revisions->-1 AS plan
    FROM test_library WHERE target=$1 AND name=$2 FOR UPDATE`,
      [target, name],
    )
  ).rows[0];
}
const lock = (client, target, name) =>
  client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [target, name]);
const visible = (script) =>
  script.split(/[|\r\n]+/).map((s) => s.trim().replace(/^((?:activate-)?fill .+?)\s*=\s*.*$/i, '$1'));
export function differences(before, after) {
  const changes = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++)
    if (before[i] !== after[i])
      changes.push({ step: i + 1, before: before[i] || null, after: after[i] || null });
  return changes;
}
async function review(target, input, member) {
  check(member.role === 'manager', 'A project manager must review step changes.', 403);
  check(typeof input.id === 'string' && /^[a-f0-9-]{36}$/.test(input.id), 'Select a change.');
  return transaction(async (client) => {
    const row = (
      await client.query(
        "SELECT * FROM workflow_reports WHERE target=$1 AND id=$2 AND state='pending' FOR UPDATE",
        [target, input.id],
      )
    ).rows[0];
    check(row, 'This change is no longer pending.', 409);
    const report = { ...row.report, reviewer: member.name, reviewedAt: new Date() };
    if (input.action === 'approve') {
      await lock(client, target, row.name);
      const current = await latest(client, target, row.name);
      check(
        current && current.id === report.base.id && current.revision === report.base.revision,
        'A newer revision exists. Recheck the workflow.',
        409,
      );
      report.library = await saveTest(row.plan, client);
    }
    await client.query('UPDATE workflow_reports SET state=$2, report=$3, plan=NULL WHERE id=$1', [
      row.id,
      input.action === 'approve' ? 'approved' : 'rejected',
      report,
    ]);
    return report;
  });
}
export async function projectLearning(input, member) {
  const { target, action } = input;
  lookup(target);
  const admin = member.role === 'manager' && (!process.env.QA_WORKER_SECRET || member.admin);
  if (action === 'workflows') {
    const { settings } = await config(target);
    const { rows } = await db.query(
      `SELECT DISTINCT ON(name) name,report->'library' AS library,report->'fields' AS fields,
      report->>'goal' AS goal,report->>'destination' AS destination,report->>'expected' AS expected,report->'rejection' AS rejection
      FROM workflow_reports WHERE target=$1 AND state IN ('saved','approved') AND report ? 'fields' ORDER BY name,recorded_at DESC`,
      [target],
    );
    return { learn: settings.learn, workflows: rows };
  }
  if (action === 'approve' || action === 'reject') return review(target, input, member);
  if (action === 'configure') {
    check(admin, 'Server administrator access required.', 403);
    const settings = policy(input.settings);
    const documents = input.documents;
    check(
      Array.isArray(documents) &&
        documents.length <= 20 &&
        documents.every(
          (d) =>
            typeof d?.title === 'string' &&
            d.title.trim() &&
            d.title.length <= 120 &&
            typeof d.text === 'string' &&
            d.text.trim() &&
            d.text.length <= 120000,
        ),
      'Use up to 20 named documents of 120,000 characters each.',
    );
    await db.query(
      `INSERT INTO research_settings(target,settings,documents) VALUES($1,$2,$3)
        ON CONFLICT(target) DO UPDATE SET settings=excluded.settings,documents=excluded.documents`,
      [target, settings, JSON.stringify(documents.map(({ title, text }) => ({ title, text })))],
    );
    cache.clear();
  } else check(action === 'get', 'Unknown research operation.');
  const { settings, documents } = await config(target);
  const { rows } = await db.query(
    `SELECT id,name,recorded_at,state,report,plan->>'script' AS candidate FROM workflow_reports WHERE target=$1 ORDER BY recorded_at DESC LIMIT 60`,
    [target],
  );
  return {
    models: visionModels().map(({ model, url, on, effort, local }) => ({
      model,
      origin: url.origin,
      on,
      effort,
      local,
    })),
    admin,
    manager: member.role === 'manager',
    providers: providers(process.env),
    settings: admin ? settings : { mode: settings.mode, learn: settings.learn },
    documents: admin ? documents : documents.map(({ title }) => ({ title })),
    reports: rows,
  };
}
// Re-read approval on each review and immediately before dispatch. Never
// derive executable shortcuts from model context or unapproved drafts.
export async function approvedNavigation(target) {
  const { rows } = await db.query('SELECT journal FROM learning_journals WHERE target=$1', [target]);
  const journal = rows[0]?.journal;
  const version = journal?.versions.find((v) => v.id === journal.approved?.version);
  if (journal?.target === target && version?.approved && typeof version.approvedScript === 'string' &&
      createHash('sha256').update(version.approvedScript).digest('hex') === journal.approved.planDigest &&
      !hasExitContext(version.approvedScript))
    return { version: version.id, script: version.approvedScript };
}

async function knowledge(target, documents) {
  const items = [];
  for (const { title, text } of documents) {
    for (let i = 0; i < text.length; i += 700)
      items.push({
        source: 'Manual',
        title: title + ' · section ' + (i / 700 + 1),
        text: text.slice(i, i + 800),
      });
  }
  const journal = (await db.query('SELECT journal FROM learning_journals WHERE target=$1', [target])).rows[0]
    ?.journal;
  const approved = journal?.versions.find((v) => v.id === journal.approved?.version);
  if (approved && !hasExitContext(approved.approvedScript))
    for (const line of approved.approvedScript.split('\n'))
      items.push({
        source: 'Approved knowledge',
        title: 'Version ' + approved.id.slice(0, 8),
        text: visible(line).join(' → '),
      });
  const events = await db.query(
    `SELECT id,kind,payload FROM knowledge_events e WHERE target=$1 AND kind IN ('scan','rule','contribution')
    AND NOT EXISTS(SELECT 1 FROM knowledge_events r WHERE r.target=e.target AND
    ((r.kind='retireScan' AND r.payload->>'scanId'=e.id::text) OR (r.kind='retire' AND r.payload->>'rule'=e.id::text)))
    ORDER BY id DESC LIMIT 30`,
    [target],
  );
  for (const { id, kind, payload } of events.rows) {
    if (kind === 'scan') {
      for (const screen of payload.screens || [])
        if (screen.journey?.length)
          items.push({ source: 'Map', title: 'Session ' + id, text: screen.journey.join(' → ') });
    } else if (payload.note)
      items.push({ source: 'Project ' + kind, title: 'Entry ' + id, text: payload.note });
  }
  const runs = await db.query(
    `SELECT state->>'name' AS name,state->>'script' AS script FROM campaigns
    WHERE state->>'target'=$1 AND state->>'status'='passed' AND coalesce(state->'profiles','[]')='[]'
    ORDER BY updated_at DESC LIMIT 20`,
    [target],
  );
  for (const row of runs.rows)
    if (row.script)
      items.push({
        source: 'Passed campaign',
        title: row.name,
        text: visible(row.script)
          .filter((s) => /^(click|fill|available) /.test(s))
          .join(' → '),
      });
  const library = await db.query(
    `SELECT name,revisions->-1 AS plan FROM test_library WHERE target=$1 ORDER BY id DESC LIMIT 50`,
    [target],
  );
  for (const { name, plan } of library.rows)
    if (!plan.profiles?.length) {
      const path = visible(plan.script)
        .filter((s) => /^(click|fill|available) /.test(s))
        .join(' → ');
      if (path) items.push({ source: 'Library', title: name, text: path });
    }
  const verified = await db.query(
    "SELECT DISTINCT ON(name) name,report FROM workflow_reports WHERE target=$1 AND state IN ('saved','approved') AND report ? 'fields' ORDER BY name,recorded_at DESC LIMIT 60",
    [target],
  );
  for (const row of verified.rows)
    items.push({
      source: 'Verified workflow',
      title: row.name + ' v' + row.report.library.revision,
      text: row.report.actions.map((a) => a.label).join(' → '),
    });
  return items;
}

export async function startLearning(target, task, request, steps) {
  const { settings, documents } = await config(target);
  check(request?.name === undefined || typeof request.name === 'string', 'Invalid workflow name.');
  const name = task && (request?.name?.trim() || task.goal.slice(0, 80));
  check(!name || name.length <= 80, 'Name the workflow using up to 80 characters.');
  const save = !!task && settings.learn && request?.save === true;
  const prior =
    task &&
    (
      await db.query(
        "SELECT report FROM workflow_reports WHERE target=$1 AND name=$2 AND state IN ('saved','approved') AND report ? 'fields' ORDER BY recorded_at DESC LIMIT 1",
        [target, name],
      )
    ).rows[0]?.report;
  const local = await knowledge(target, documents);
  const search = async (query) => {
    const key = JSON.stringify([target, query]);
    if (settings.cache && cache.get(key)?.until > Date.now()) return cache.get(key).items;
    const items = await lookupSource(query, process.env);
    if (settings.cache && items.length) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, { items, until: Date.now() + 900000 });
    }
    return items;
  };
  const models = eligibleModels(visionModels(), settings);
  const notices = [];
  const runtime = researcher({
    notices,
    settings,
    local,
    env: process.env,
    search,
    interpret: routeScreens(models, interpretScreen, notices),
    baseline: prior?.actions,
  });
  if (prior)
    runtime.references.push({ source: 'Baseline', title: name + ' v' + prior.library.revision, id: 1 });
  return { ...runtime, save, name, target, offset: steps.length, prior };
}

export async function finishLearning(runtime, task, result, steps, actor) {
  const { target, name, references, notices, offset, prior } = runtime;
  const actions = task.history.map(({ label, action, field, step, structure, reason }) => ({
    label,
    action,
    field,
    structure,
    reason,
    selector: action === 'click' ? step.slice(6) : step.slice(5).split(' = ')[0],
  }));
  const report = {
    actor,
    goal: task.goal,
    destination: task.destination,
    expected: task.expected,
    rejection: task.rejection,
    fields: [...task.fields.keys()],
    actions,
    references,
    notices,
    status: result.status,
    findings: result.findings,
    guidance: result.guidance,
  };
  const script = steps.slice(offset).join(' | ');
  const id = randomUUID();
  return transaction(async (client) => {
    await lock(client, target, name);
    const current = await latest(client, target, name);
    const passed = result.status === 'passed';
    let state = 'observed',
      plan = null;
    if (current) {
      report.base = { id: current.id, revision: current.revision };
      report.changes = passed
        ? differences(visible(current.plan.script), visible(script))
        : differences(
            visible(current.plan.script).slice(0, steps.length - offset),
            visible(script).filter(Boolean),
          );
      report.screenChanges = actions.flatMap((a, i) =>
        prior?.actions[i] && prior.actions[i].structure !== a.structure ? [i + 1] : [],
      );
    }
    if (passed && !offset) {
      const candidate = { target, name, script, mode: 'standard', execution: 'supervised' };
      if (!current) {
        report.library = await saveTest(candidate, client, { createOnly: true });
        state = report.library ? 'saved' : 'conflict';
      } else if (!prior || prior.library.id !== current.id || prior.library.revision !== current.revision) {
        state = 'conflict';
      } else if (report.changes.length) {
        state = 'pending';
        plan = candidate;
      } else state = 'verified';
    } else if (passed) state = 'partial';
    await client.query(
      'INSERT INTO workflow_reports(id,target,name,state,report,plan) VALUES($1,$2,$3,$4,$5,$6)',
      [id, target, name, state, report, plan],
    );
    return {
      id,
      state,
      library: report.library,
      base: report.base,
      changes: report.changes,
      screenChanges: report.screenChanges,
    };
  });
}

// An exact saved replay may propose changing labels, never test data, assertions or test conditions.
export async function proposeRecovery(item, test, runId) {
  const match = /^library-(\d+)-v(\d+)$/.exec(item.release.planId);
  if (
    !match ||
    !item.autoHeal ||
    item.profiles?.length ||
    item.mode !== 'standard' ||
    !(await config(item.target)).settings.learn
  )
    return;
  const row = (
    await db.query(
      'SELECT name, revisions->-1 AS plan FROM test_library WHERE target=$1 AND id=$2 AND jsonb_array_length(revisions)=$3',
      [item.target, match[1], Number(match[2])],
    )
  ).rows[0];
  if (!row || /[\r\n]/.test(row.plan.script)) return;
  const original = row.plan.script.split('|').map((s) => s.trim());
  if (original.length !== test.steps.length || test.steps.some((s) => s.status !== 'passed' || s.decision))
    return;
  const next = [...original];
  for (const [i, event] of test.steps.entries()) {
    if (!event.healed) continue;
    if (!event.replacement) return;
    const parts = /^(click|fill) ([^{}]+?)( = .+)?$/.exec(original[i]);
    if (!parts || (parts[1] === 'fill' && !parts[3])) return;
    next[i] = parts[1] + ' ' + event.replacement + (parts[3] || '');
  }
  const script = next.join(' | ');
  const changes = differences(visible(row.plan.script), visible(script));
  if (!changes.length) return;
  const base = { id: match[1], revision: Number(match[2]) };
  const report = {
    base,
    status: 'passed',
    goal: row.name,
    actor: 'Campaign runner',
    runId,
    changes,
    findings: [],
    actions: changes.map((c) => ({
      label: c.after,
      reason: 'Same stable control identity and equivalent label.',
    })),
    guidance: 'Verified in a passing campaign. Only control labels changed.',
  };
  const id = randomUUID();
  await db.query(
    "INSERT INTO workflow_reports(id,target,name,state,report,plan) VALUES($1,$2,$3,'pending',$4,$5)",
    [id, item.target, row.name, report, { ...row.plan, name: row.name, script }],
  );
  return id;
}
