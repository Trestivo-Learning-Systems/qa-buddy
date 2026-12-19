import { assertion, requirementLines, splitScenario, validStep, tabPlanIssue } from '../runner/step-syntax.mjs';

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
  const parts = script.split('|').map((step) => step.trim());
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

export function classify(cases, app) {
  const seen = new Map(),
    outcomes = new Map();
  for (const item of cases) {
    if (item.staged) seen.set(scenarioKey(item.script), item.source);
  }
  for (const item of cases) {
    item.issue = item.migrationGap || (
      item.draft != null
        ? problem(item.draft, app) || 'Confirm your changes before adding this case.'
        : problem(item.script, app) || (item.reviewed ? '' : item.note));
    const key = scenarioKey(item.script);
    const result = key.split('|').at(-1);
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

export function batchText(existing, cases) {
  const text = [existing.trimEnd(), ...cases.map((item) => item.script)].filter(Boolean).join('\n');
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
export function batchPlans(existing, cases) {
  const plans = [];
  let batch = [];
  const prefix = existing.trim();
  for (const item of cases) {
    if (item.status !== 'Ready' || item.draft != null || item.staged) continue;
    try {
      batchText(plans.length ? '' : prefix, [...batch, item]);
      batch.push(item);
    } catch {
      if (!batch.length) throw Error('The next case does not fit. Start a new campaign or shorten the draft.');
      plans.push({ number: plans.length + 1, cases: batch, script: batchText(plans.length ? '' : prefix, batch) });
      batch = [item];
      batchText('', batch);
    }
  }
  if (batch.length)
    plans.push({ number: plans.length + 1, cases: batch, script: batchText(plans.length ? '' : prefix, batch) });
  return plans;
}

/** A portable traceability record that links every imported source ID to its proposed plan. */
export function planManifest(existing, cases) {
  const plans = batchPlans(existing, cases);
  return {
    format: 'qa-buddy-migration-manifest-1',
    generatedAt: new Date().toISOString(),
    plans: plans.map((plan) => ({
      plan: plan.number,
      scenarios: plan.cases.length,
      sourceCases: plan.cases.map((item) => ({
        id: item.id || null,
        title: item.title || null,
        source: item.source,
        scenario: item.script,
        ...(item.sourceMap ? {sourceMap:item.sourceMap.split('\n')} : {}),
      })),
    })),
  };
}

const savedKeys = [
  'sourceMap', 'migrationGap',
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
export function saveQueue(cases) {
  return JSON.stringify({ format: 'qa-buddy-migration-1', cases }, ['format', 'cases', ...savedKeys], 2);
}

export async function restoreQueue(file) {
  if (file.size > 16 * 1024 * 1024) throw Error('The saved queue exceeds 16 MB.');
  const data = JSON.parse(await file.text());
  if (
    data?.format !== 'qa-buddy-migration-1' ||
    !Array.isArray(data.cases) ||
    !data.cases.length ||
    data.cases.length > 1000
  )
    throw Error('Choose a QA Buddy migration JSON file.');
  return data.cases.map((item) => {
    if (!item?.source || typeof item.script !== 'string') throw Error('Invalid saved case.');
    const result = {};
    for (const key of savedKeys) {
      if (!Object.hasOwn(item, key)) continue;
      const type = ['reviewed', 'staged'].includes(key) ? 'boolean' : 'string';
      if (typeof item[key] !== type) throw Error('Invalid saved field.');
      result[key] = item[key];
    }
    return result;
  });
}
