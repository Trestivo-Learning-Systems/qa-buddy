import { exitMigration, exitBatchIssue, exitIssue, assertion, requirementLines, sensitiveIdentifier, splitScenario, validStep, tabPlanIssue } from '../runner/step-syntax.mjs';

const columns = {
  id: ['id', 'case id', 'test id', 'test case id', 'tc id', 'key'],
  title: ['title', 'case', 'test case', 'test case name', 'test name', 'name', 'summary', 'scenario'],
  prerequisites: ['prerequisite', 'prerequisites', 'preconditions', 'precondition', 'setup', 'given'],
  steps: ['step', 'steps', 'test steps', 'test step', 'action', 'actions', 'procedure', 'when'],
  expected: [
    'expected',
    'expected result',
    'expected results',
    'expected outcome',
    'expected behavior',
    'then',
  ],
};
function field(label) {
  const key = label
    .toLowerCase()
    .trim()
    .replace(/[_\s-]+/g, ' ');
  return Object.keys(columns).find((name) => columns[name].includes(key));
}

const clean = (line) =>
  line
    .trim()
    .replace(/^(?:[-*]|\d+[.)])\s+/, '')
    .trim();
function action(step) {
  const enter = step.match(/^(?:enter|type) ["“]([^"”]+)["”] (?:in|into) (.+)$/i);
  if (enter) return 'fill ' + enter[2] + ' = ' + enter[1];
  return step
    .replace(/^click (?:on )?["“]([^"”]+)["”]$/i, 'click $1')
    .replace(/^click on /i, 'click ')
    .replace(/^(click|fill|reload|choose|see|absent|available|ocr|image|click-image)\b/i, (verb) =>
      verb.toLowerCase(),
    );
}
function expectation(text) {
  const visible = text.match(
    /^(?:verify (?:that )?)?["“]([^"”]+)["”] (?:is|should be) (visible|displayed|hidden)$/i,
  );
  if (visible) return (/hidden/i.test(visible[2]) ? 'absent ' : 'see ') + visible[1];
  const step = action(text);
  return assertion.test(step) ? step : 'see ' + text;
}

function propose(item) {
  const reasons = [];
  if (item.prerequisites) reasons.push('Confirm the prerequisites in the test environment.');
  if (
    /\b(?:manually|human approval|captcha|visual inspection)\b/i.test([item.steps, item.expected].join(' '))
  )
    reasons.push('Check whether this case requires a person.');
  const steps = (item.steps || '').split(/[\n|]/).map(clean).filter(Boolean).map(action);
  const expected = item.expected?.trim();
  if (expected) {
    if (/[\n|]/.test(expected)) reasons.push('Review the separate expected results.');
    const check = expectation(expected);
    if (/^(verify|check|confirm|ensure)\b|\bshould\b/i.test(expected) && check === 'see ' + expected)
      reasons.push('Replace the description with the exact visible text.');
    steps.push(check);
  } else if (!item.plain) reasons.push('Add the expected result.');
  if (
    item.plain &&
    steps.length === 1 &&
    !validStep(steps[0]) &&
    !/^(fill|upload|api|outcome)\b/i.test(steps[0])
  ) {
    reasons.push('Confirm this line is literal visible text.');
    steps[0] = expectation(steps[0]);
  }
  const script = steps.join(' | ');
  return { ...item, script, note: reasons.join(' ') };
}

function tableCases(rows, source, rowNumbers) {
  const index = rows.findIndex((row) => {
    const headers = row.map(field);
    return headers.includes('steps') && headers.includes('expected');
  });
  if (index < 0) throw Error('Use a header row with Steps and Expected Result columns.');
  const headers = rows[index].map(field);
  const known = headers.filter(Boolean);
  if (new Set(known).size !== known.length)
    throw Error('Multiple columns match one field. Rename the duplicate headers.');
  const cases = [];
  rows.slice(index + 1).forEach((row, i) => {
    if (!row.some((value) => value.trim())) return;
    const item = { source: source + ' · row ' + (rowNumbers?.[index + i + 1] ?? index + i + 2) };
    headers.forEach((name, col) => {
      if (name) item[name] = (row[col] || '').trim();
    });
    cases.push(propose(item));
  });
  return cases;
}

function textCases(text, source) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => clean(line.replace(/^#+\s*/, '')))
    .filter(Boolean);
  const labels = lines.map((line) => {
    const match = line.match(/^([^:]{1,32}):\s*(.*)$/);
    return match && field(match[1]) ? [field(match[1]), match[2]] : null;
  });
  if (!labels.some((pair) => ['steps', 'expected'].includes(pair?.[0])))
    return lines.map((steps, i) => propose({ source: source + ' · line ' + (i + 1), steps, plain: true }));
  const cases = [];
  let item = {};
  let last;
  function flush() {
    if (last) cases.push(propose({ ...item, source: source + ' · case ' + (cases.length + 1) }));
    item = {};
  }
  lines.forEach((line, i) => {
    const [key, value] = labels[i] || [last || 'title', line];
    if (
      labels[i] &&
      ((['id', 'title'].includes(key) && (item[key] || item.steps || item.expected)) ||
        (key === 'steps' && item.expected))
    )
      flush();
    item[key] = [item[key], value].filter(Boolean).join('\n');
    last = key;
  });
  flush();
  return cases;
}

export function parseSections(name, sections) {
  const cases = [],
    warnings = [];
  for (const section of sections) {
    const source = [name, section.name].filter(Boolean).join(' · ');
    try {
      const entries = section.rows
        ? tableCases(section.rows, source, section.rowNumbers)
        : textCases(section.text, source);
      if (!entries.length) throw Error('No cases or readable text.');
      if (entries.length > 1000) throw Error('Split this section into groups of up to 1,000 cases.');
      cases.push(...entries);
    } catch (error) {
      warnings.push(source + ' — ' + error.message);
    }
    if (cases.length > 1000) throw Error('Split this file into groups of up to 1,000 cases.');
  }
  if (!cases.length) throw Error(warnings.join('\n') || 'No readable cases.');
  return { cases, warnings };
}

export async function readCases(file) {
  if (file.size > 10 * 1024 * 1024) throw Error('Choose a file up to 10 MB.');
  const ext = file.name.split('.').pop().toLowerCase();
  let sections;
  if (['docx', 'xlsx', 'pdf'].includes(ext)) {
    const { officeSections, pdfSections } = await import('./office.js');
    sections = await (ext === 'pdf' ? pdfSections(file) : officeSections(file, ext));
  } else if (['txt', 'md', 'markdown', 'csv', 'tsv'].includes(ext)) {
    if (file.size > 1024 * 1024) throw Error('Split text files into 1 MB parts.');
    const { delimitedRows, readText } = await import('./documents.js');
    const text = await readText(file);
    sections = ['csv', 'tsv'].includes(ext)
      ? [{ rows: delimitedRows(text, ext === 'csv' ? ',' : '\t') }]
      : [{ text }];
  } else throw Error('Choose a supported QA document.');
  return parseSections(file.name, sections);
}

export const missingTargetIssue = 'Choose a configured campaign target before planning.';

export function problem(script, app) {
  if (app?.kind === 'missing') return missingTargetIssue;
  if (!script.trim() || /[\r\n]/.test(script)) return 'Use one scenario per line.';
  const scenario = splitScenario(script);
  const exit = exitIssue(scenario, app);
  if (exit) return exit;
  const parts = scenario.steps[0].startsWith('verified-exit ') ? scenario.steps : script.split('|').map((step) => step.trim());
  if (parts.length > 24) return 'Split this case into at most 24 steps.';
  if (parts.some((step) => !validStep(step) || /^(?:api |status |json |upload |outcome )/.test(step)))
    return 'Check step syntax, remove sensitive inputs and keep each step to 250 characters.';
  if (!assertion.test(parts.at(-1))) return 'End with an assertion such as see Welcome.';
  const issue = tabPlanIssue(parts, app);
  if (issue) return issue;
  if (app && app.kind !== 'unselected' && parts.some((step) => !validStep(step, app)))
    return 'The selected target does not support one or more steps. Review the steps or change targets.';
  return '';
}

const scenarioKey = (script) =>
  script
    .split('|')
    .map((step) => step.trim())
    .join('|');

function caseKey(item) {
  const key = scenarioKey(item.script);
  return splitScenario(item.script).steps[0].startsWith('verified-exit ')
    ? JSON.stringify([key, item.source, item.sourceMap])
    : key;
}

export function classify(cases, app, verifiedControls) {
  const seen = new Map(),
    outcomes = new Map();
  for (const item of cases) {
    if (item.staged) seen.set(caseKey(item), item.source);
  }
  for (const item of cases) {
    const wrongTarget = item.uftTarget && (app?.kind !== 'windows' || app.target !== item.uftTarget);
    item.issue = item.migrationGap || (wrongTarget && 'Select the Windows target used for control review.') ||
      (item.uftImportId && !verifiedControls?.has(item) &&
        'Unable to verify reviewed controls. Check approved Windows discovery and reopen Migration.') || (
      item.draft != null
        ? problem(item.draft, app) || 'Confirm your changes before adding this case.'
        : problem(item.script, app) || (item.reviewed ? '' :
          splitScenario(item.script).steps[0].startsWith('verified-exit ')
            ? 'Confirm equivalent authentication, mapped disposable window and this synthetic iteration.'
            : item.note));
    const key = caseKey(item);
    const result = scenarioKey(item.script).split('|').at(-1);
    item.related = '';
    if (item.staged) item.status = 'Added';
    else if (item.issue) item.status = 'Review';
    else if (seen.has(key)) {
      item.status = 'Duplicate';
      item.related = 'Same scenario as ' + seen.get(key);
    } else item.status = 'Ready';
    if (item.status === 'Ready' || item.staged) {
      if (outcomes.has(result)) item.related = 'Same final check as ' + outcomes.get(result);
      else outcomes.set(result, item.source);
      if (!seen.has(key)) seen.set(key, item.source);
    }
    if (item.status !== 'Ready') item.selected = false;
  }
}

// Requirements can contain profile and edge prefixes or free-form prose.
function requirementSteps(text, mode, kind) {
  return requirementLines(text, kind).flatMap((line) => {
    const { edge, steps } = splitScenario(line);
    return mode === 'standard' && edge ? [] : steps;
  });
}

export function hasTabCheck(text, mode) {
  return requirementSteps(text, mode, 'windows').some((step) => step.startsWith('exact-tab-selection '));
}

export function existingTabIssue(text, app, mode) {
  return tabPlanIssue(requirementSteps(text, mode, app?.kind), app);
}

export function batchText(existing, cases, prior = []) {
  const text = [existing.trimEnd(), ...cases.map((item) => item.script)].filter(Boolean).join('\n');
  const issue = exitBatchIssue(requirementLines(text, 'windows').map(splitScenario));
  if (issue) throw Error(issue);
  const entries = [...prior, ...migrationEntries(cases)];
  if (entries.length && !exitMigration(text, entries))
    throw Error('Start a separate campaign for each reviewed exit workflow.');
  if (text.split('\n').filter((line) => line.trim()).length > 16 || text.length > 12000)
    throw Error(
      'This batch exceeds 16 scenarios or 12,000 characters. Choose fewer cases or start a new campaign.',
    );
  return text;
}

/**
 * Split reviewed, runnable cases into independently reviewable campaign plans.
 * The caller still creates and approves each campaign, so this does not imply
 * that every imported case has been tested.
 */
export function batchPlans(existing, cases, prior = []) {
  const plans = [];
  let batch = [];
  const prefix = existing.trim();
  const planText = items => plans.length ? batchText('', items) : batchText(prefix, items, prior);
  for (const item of cases) {
    if (item.status !== 'Ready' || item.draft != null || item.staged) continue;
    try {
      planText([...batch, item]);
      batch.push(item);
    } catch {
      if (!batch.length) throw Error('The next case does not fit. Start a new campaign or shorten the draft.');
      plans.push({ number: plans.length + 1, cases: batch, script: planText(batch) });
      batch = [item];
      batchText('', batch);
    }
  }
  if (batch.length)
    plans.push({ number: plans.length + 1, cases: batch, script: planText(batch) });
  return plans;
}

function manifestCase(item) {
  return {
    id: item.id || null,
    title: item.title || null,
    source: item.source,
    scenario: item.script,
    ...(item.sourceMap ? { sourceMap: item.sourceMap.split('\n') } : {}),
  };
}

// Only the generated exit trace belongs with the campaign. Do not forward
// original requirements, queue fields, or the contents of imported files.
function migrationEntries(cases) {
  return cases.filter(item => item.sourceMap && /^as [\w.-]+: verified-exit /.test(item.script))
    .map(item => {
      const { source, scenario, sourceMap } = manifestCase(item);
      return { source, scenario, sourceMap };
    });
}

export function migrationBatch(existing, cases, prior) {
  return { text: batchText(existing, cases, prior), migration: migrationEntries(cases) };
}

/** A portable traceability record that links every imported source ID to its proposed plan. */
export function planManifest(existing, cases, prior) {
  const plans = batchPlans(existing, cases, prior);
  return {
    format: 'qa-buddy-migration-manifest-1',
    generatedAt: new Date().toISOString(),
    staged: cases.filter(item => item.staged).map(manifestCase),
    plans: plans.map((plan) => ({
      plan: plan.number,
      scenarios: plan.cases.length,
      sourceCases: plan.cases.map(manifestCase),
    })),
  };
}

const savedKeys = [
  'sourceMap', 'migrationGap', 'uftImportId', 'uftTarget', 'uftWindow', 'uftRequirements', 'uftProof',
  'source',
  'id',
  'title',
  'prerequisites',
  'steps',
  'expected',
  'script',
  'draft',
  'note',
  'reviewed',
  'staged',
];
export const reviewSuffix = ' · reviewed controls';
export const controlReviewTitle = 'UFT Windows workflow with control review';

export function saveQueue(cases) {
  // Keep selection membership outside the editable case records. Older readers
  // must not silently open reviewed queues without validating their provenance.
  const queue = cases.some(item => item?.uftImportId !== undefined)
    ? { format: 'qa-buddy-migration-2', selections: cases.map(item => item?.uftImportId ?? null),
        cases: cases.map(encodeReview) }
    : { format: 'qa-buddy-migration-1', cases };
  return JSON.stringify(queue, ['format', 'selections', 'cases', ...savedKeys], 2);
}

// Keep each executable source location distinct from the legacy grammar on
// disk, even when a single line is copied out of a multi-step review.
function encodeReview(item) {
  if (!item?.uftImportId || typeof item.sourceMap !== 'string' || item.steps !== item.sourceMap) return item;
  const trace = item.sourceMap.replace(/^(.+?\/Script\.mts):([1-9]\d*) (?=\S+ @)/gim, '$1#review:L$2 ');
  return { ...item, steps: trace, sourceMap: trace };
}

function decodeReview(item) {
  if (typeof item.sourceMap !== 'string' || item.steps !== item.sourceMap) return false;
  const saved = item.sourceMap;
  item.steps = item.sourceMap = saved.replace(/^(.+?\/Script\.mts)#review:L([1-9]\d*) (?=\S+ @)/gim, '$1:$2 ');
  return encodeReview(item).sourceMap === saved;
}

// Only operations emitted by the UFT importer for each discovery type.
const reviewedOperations = new Map([
  ['Button', ['click', 'exact-name', 'exact-button-text']],
  ['Edit', ['click', 'exact-name', 'fill']],
  ['Text', ['click', 'exact-name']],
  ['Tab', ['exact-tab-selection']],
  ['CheckBox', ['set-check']],
  ['RadioButton', ['set-radio']],
  ['ComboBox', ['select-item']],
]);

export function supportsRequirement(type, requirement) {
  return reviewedOperations.get(type)?.some(operation =>
    (checkpointProperties.get(operation) ?? operation) === requirement);
}

export function compatibleReviewedSteps(steps, types) {
  return steps.every(step => {
    const [operation, selector] = step.split(' ');
    const type = types.get(selector);
    return !type || reviewedOperations.get(type)?.includes(operation);
  });
}

// Keep the trust anchor outside the queue. IndexedDB structured-clones a
// non-extractable CryptoKey, and the upgrade transaction serializes first use.
let reviewKey;
async function openReviewKey() {
  const fresh = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  if (typeof window === 'undefined') return fresh;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('qa-buddy-uft-reviews', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys').add(fresh, 'uft');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('keys').objectStore('keys').get('uft');
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    };
  });
}

// Each folder selection has a fresh random import ID. Bind every reviewed
// row to its ordinal and total within that selection, even in mixed queues.
function reviewData(item, index, count) {
  return new TextEncoder().encode(JSON.stringify([item.uftImportId, item.uftTarget, item.uftWindow, index, count, item.source, item.sourceMap,
    item.script, item.expected, item.migrationGap, item.uftRequirements, item.staged === true]));
}

// Seal importer output and authenticated changes to reviewed rows.
export async function sealReview(item, index = 0, count = 1) {
  const key = await (reviewKey ??= openReviewKey());
  const signature = await crypto.subtle.sign('HMAC', key, reviewData(item, index, count));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

async function authenticReview(item, index, count) {
  if (!globalThis.crypto?.subtle) return false;
  if (typeof item.uftProof !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(item.uftProof)) return false;
  const key = await (reviewKey ??= openReviewKey());
  return crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(item.uftProof), c => c.charCodeAt(0)), reviewData(item, index, count));
}

// Partial reviews have no executable requirements to revalidate. Keep the
// signed location and diagnostics, but discard the entire partial scenario
// before it enters the UI queue. Never sign an edited or reordered row.
export async function redactBlockedReviews(cases) {
  for (const item of cases) {
    if (!item.uftImportId || !item.migrationGap || (!item.sourceMap && !item.expected)) continue;
    const rows = cases.filter(row => row.uftImportId === item.uftImportId);
    const index = rows.indexOf(item);
    const snapshot = { ...item };
    if (snapshot.script || snapshot.staged || snapshot.uftRequirements != null ||
        snapshot.steps !== snapshot.sourceMap || !await authenticReview(snapshot, index, rows.length))
      throw Error('Could not verify the blocked workflow. Import the folder again.');
    snapshot.steps = snapshot.sourceMap = snapshot.expected = '';
    snapshot.uftProof = await sealReview(snapshot, index, rows.length);
    Object.assign(item, snapshot);
  }
}

// Prepare the new proofs before applying a batch so failure leaves the queue intact.
export async function prepareStaging(cases, batch, staged) {
  const changes = await Promise.all(batch.map(async item => {
    if (!item.uftImportId) return { staged };
    const rows = cases.filter(row => row.uftImportId === item.uftImportId);
    const index = rows.indexOf(item);
    const snapshot = { ...item };
    if (index < 0 || !await authenticReview(snapshot, index, rows.length))
      throw Error('Could not verify the reviewed workflow. Import the folder again.');
    return { staged, uftProof: await sealReview({ ...snapshot, staged }, index, rows.length) };
  }));
  return () => batch.forEach((item, index) => Object.assign(item, changes[index]));
}

const workflowSource = /^((.*\/)?Action0\/Script\.mts) · row [1-9]\d*$/i;
// These records are reserved for signed reviews, even if the source label
// and map are removed. Ordinary document steps can still cite script lines.
const reviewTrace = /\/Script\.mts(?:#review:L\d+\b|:\d+\s+Reviewed control\b)/i;
const checkpointProperties = new Map([
  ['exact-name', 'name'],
  ['exact-button-text', 'text'],
  ['exact-tab-selection', 'selection'],
]);

// Match the importer's nearest project root. Top-level Shared actions cannot
// receive private approvals, even when the selected folder is itself a project.
function ownsReview(path, project, projects) {
  if (path.length > 512 || /(^|\/)\.\.?(\/|$)|[\\\x00-\x1f]|^\/|\/\//.test(path)) return false;
  let parent = path.toLowerCase().slice(0, path.lastIndexOf('/'));
  while (parent.includes('/')) {
    parent = parent.slice(0, parent.lastIndexOf('/'));
    if (projects.has(parent + '/')) return parent + '/' === project;
  }
  return project === '' && !/^shared\//i.test(path);
}

export async function restoreQueue(file, confirmLegacy) {
  if (file.size > 16 * 1024 * 1024) throw Error('The saved queue exceeds 16 MB.');
  const data = JSON.parse(await file.text());
  const versioned = data?.format === 'qa-buddy-migration-2';
  if (
    (!versioned && data?.format !== 'qa-buddy-migration-1') ||
    !Array.isArray(data.cases) ||
    !data.cases.length ||
    data.cases.length > 1000
  )
    throw Error('Choose a QA Buddy migration JSON file.');
  const mismatch = 'Could not verify the saved UFT source map and checkpoints in this browser. Import the folder again.';
  if (versioned && (!Array.isArray(data.selections) || data.selections.length !== data.cases.length ||
      !data.selections.some(Boolean)))
    throw Error(mismatch);
  // Reconstruct each selection separately, even when rows are interleaved.
  // Workflows without control reviews have no import ID.
  const imports = new Map();
  for (const [index, item] of data.cases.entries()) {
    if (typeof item?.source !== 'string') continue;
    const id = item.uftImportId;
    const workflow = item.source.endsWith(reviewSuffix)
      ? workflowSource.exec(item.source.slice(0, -reviewSuffix.length)) : null;
    const selection = versioned ? data.selections[index] : null;
    if (selection !== (id ?? null)) throw Error(mismatch);
    if (id === undefined) {
      if (item.source.endsWith(reviewSuffix) || item.title === controlReviewTitle ||
          Object.hasOwn(item, 'uftTarget') || Object.hasOwn(item, 'uftWindow') || Object.hasOwn(item, 'uftRequirements') || Object.hasOwn(item, 'uftProof') ||
          [item.steps, item.sourceMap].some(value => typeof value === 'string' && reviewTrace.test(value)))
        throw Error(mismatch);
      continue;
    }
    if (!versioned || !workflow || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
        !decodeReview(item)) throw Error(mismatch);
    if (!imports.has(id)) imports.set(id, { rows: [], projects: new Set(), approvals: new Map(), workflows: new Map() });
    imports.get(id).rows.push(item);
    imports.get(id).projects.add((workflow[2] ?? '').toLowerCase());
    imports.get(id).workflows.set(item.source, workflow);
  }
  for (const { rows } of imports.values()) {
    for (const [index, item] of rows.entries()) {
      if (!(await authenticReview(item, index, rows.length))) throw Error(mismatch);
    }
  }
  const restored = data.cases.map((item) => {
    if (!item?.source || typeof item.script !== 'string') throw Error('Invalid saved case.');
    const result = {};
    for (const key of savedKeys) {
      if (!Object.hasOwn(item, key)) continue;
      const type = ['reviewed', 'staged'].includes(key) ? 'boolean' : 'string';
      if (typeof item[key] !== type) throw Error('Invalid saved field.');
      result[key] = item[key];
    }
    const exit = splitScenario(result.script).steps[0].startsWith('verified-exit ');
    if (exit) {
      if (result.draft != null && (result.sourceMap != null || result.staged))
        throw Error('Invalid draft for a protected scenario. Import the project again.');
      if (result.sourceMap != null) {
        if (!exitMigration(result.script, [manifestCase(result)]))
          throw Error('Invalid exit migration source links. Import the project again.');
        result.title = 'UFT Windows workflow';
        result.steps = result.sourceMap;
        result.expected = result.script;
        delete result.id;
        delete result.prerequisites;
        delete result.note;
      }
      result.reviewed = false;
      return result;
    }
    // Document steps are free text, even when they start with a script location.
    // A UFT workflow must keep its map even if the review fields disappear.
    if (result.sourceMap != null || result.uftImportId != null ||
        (workflowSource.test(result.source) && (result.title === 'UFT Windows workflow' || (!result.draft && result.script) ||
          /\/Script\.mts(?::|#review)/i.test(result.steps)))) {
      if (result.sourceMap == null || result.steps !== result.sourceMap || result.draft != null)
        throw Error(mismatch);
      if (result.migrationGap) {
        if (result.script || result.staged || result.uftRequirements != null) throw Error(mismatch);
        return result;
      }
      const { projects, approvals, workflows } = imports.get(result.uftImportId) ?? { approvals: new Map() };
      const traced = [];
      const requirements = [];
      // The signed optional sixth field preserves explicit source classes
      // that cannot be inferred from a click or name assertion.
      let signed;
      if (result.uftImportId) {
        try { signed = JSON.parse(result.uftRequirements); } catch { throw Error(mismatch); }
        if (!Array.isArray(signed)) throw Error(mismatch);
      }
      const reviewedTypes = new Map();
      const pendingLoads = new Map();
      const [, root, prefix = ''] = workflows?.get(result.source) ?? workflowSource.exec(result.source) ?? [];
      const project = prefix.toLowerCase();
      let review, firstPath;
      for (const line of result.sourceMap.split('\n')) {
        const match = /^(.+?\/Script\.mts:[1-9]\d*) (.+)$/i.exec(line);
        if (!match) throw Error(mismatch);
        const [, at, record] = match;
        const path = at.slice(0, at.lastIndexOf(':'));
        firstPath ??= path;
        if (/^(click|fill|set-check|set-radio|select-item|exact-name|exact-button-text|exact-tab-selection) /.test(record)) {
          if (!validStep(record, { kind: 'windows' })) throw Error(mismatch);
          const [operation, selector] = record.split(' ');
          // Older signed workflows may include explicit IDs absent from discovery.
          if ((result.uftImportId || review) && sensitiveIdentifier.test(selector)) throw Error(mismatch);
          const key = at.toLowerCase();
          const previous = approvals.get(key);
          // A missing review marker on another visit must not bypass the binding.
          if (review ? previous === null : previous) throw Error(mismatch);
          if (review) {
            if (review.at !== at || !reviewedOperations.get(review.type)?.includes(operation) ||
                (reviewedTypes.has(selector) && reviewedTypes.get(selector) !== review.type) ||
                !/^@(?:id:|scope:(?:[\w.-]{1,80}\/)+)\w[\w.-]{0,79}$/.test(selector)) throw Error(mismatch);
            if (previous && (previous.selector !== selector || previous.type !== review.type ||
                previous.operation !== operation || previous.load !== review.load)) throw Error(mismatch);
            approvals.set(key, { selector, type: review.type, operation, load: review.load });
            reviewedTypes.set(selector, review.type);
          } else approvals.set(key, null);
          if (result.uftImportId) {
            const requirement = [at, review?.type ?? null, checkpointProperties.get(operation) ?? operation,
              record.slice(operation.length + 1), review?.load ?? null];
            const explicitType = signed[requirements.length]?.[5];
            if (explicitType !== undefined) {
              if (review || !reviewedOperations.get(explicitType)?.includes(operation)) throw Error(mismatch);
              requirement.push(explicitType);
            }
            requirements.push(requirement);
          }
          traced.push(record);
          review = undefined;
          continue;
        }
        // A control review must immediately precede its step at the same site.
        if (review) throw Error(mismatch);
        if (record === 'Offline repository') {
          if (!result.uftImportId || pendingLoads.has(path)) throw Error(mismatch);
          pendingLoads.set(path, at);
          continue;
        }
        const binding = /^Reviewed control (\w+)(?: for load (.+\/Script\.mts:[1-9]\d*))?$/i.exec(record);
        if (binding) {
          const [, type, load] = binding;
          if (!result.uftImportId || firstPath !== root || !ownsReview(path, project, projects) ||
              load !== pendingLoads.get(path) ||
              (load && Number(load.split(':').at(-1)) >= Number(at.split(':').at(-1)))) throw Error(mismatch);
          pendingLoads.delete(path);
          review = { at, type, load };
        } else if (!/^(RunAction|Repository|mapped via (reviewed alias|ActionInfo metadata|.+\.usr:[1-9]\d*( automatic alias)?))$/i.test(record))
          throw Error(mismatch);
      }
      // Explicit selectors can occur before or after a review of the same target.
      if (firstPath !== root || !compatibleReviewedSteps(traced, reviewedTypes)) throw Error(mismatch);
      // Explicit imports have neither a review ID nor source requirements.
      if (result.uftRequirements !== (result.uftImportId ? JSON.stringify(requirements) : undefined))
        throw Error(mismatch);
      if (review || pendingLoads.size || !traced.at(-1)?.startsWith('exact-') || traced.join(' | ') !== result.script ||
          traced.filter(step => step.startsWith('exact-')).join('\n') !== result.expected)
        throw Error(mismatch);
    }
    if (result.sourceMap != null && result.draft != null)
      throw Error('Invalid draft for a protected scenario. Import the project again.');
    return result;
  });
  // A stripped review can look identical to an explicit import. Verify every
  // unsigned executable trace after validating the entire queue.
  for (const item of restored) {
    if (item.sourceMap != null && item.script && !item.uftImportId &&
        !splitScenario(item.script).steps[0].startsWith('verified-exit ') &&
        (typeof confirmLegacy !== 'function' || await confirmLegacy(item.source, item.sourceMap) !== true))
      throw Error(mismatch);
  }
  return restored;
}
