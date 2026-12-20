export const assertion = /^(verified-exit|exact-name|exact-button-text|exact-tab-selection|available|see|absent|ocr|image|status|json|outcome) /;
// Explicit Windows actions. No inferred shortcut, modifier, key sequence or
// unverified submission. A transition must name the expected new control.
export function windowsAction(step) {
  if (typeof step !== 'string' || step.length > 250 || /[|\r\n\0]/.test(step)) return;
  const split = step.indexOf(' ');
  const op = step.slice(0, split);
  const rest = step.slice(split + 1);
  if (split <= 0) return;
  if (op === 'activate-fill') {
    if (!validStep('fill ' + rest)) return;
    const index = rest.indexOf(' = ');
    const name = rest.slice(0, index);
    if (!name.trim() || name.trim() !== name || name === '@id:' || name.startsWith('@scope:') || name.includes('=')) return;
    return { op, name, value: rest.slice(index + 3) };
  }
  if (op !== 'shortcut' && op !== 'submit') return;
  const targets = rest.split(' -> ');
  if (targets.length !== 2 || targets.some((s) => !s.trim() || s.trim() !== s || s === '@id:' || s.startsWith('@scope:'))) return;
  const [name, expected] = targets;
  if (op === 'shortcut' && /^owned F(?:[1-9]|1[0-2])$/.test(name))
    return { op, name: name.slice(6), expected, allowOwnedWindow: true };
  if (op === 'shortcut' && !/^F(?:[1-9]|1[0-2])$/.test(name)) return;
  return { op, name, expected };
}
export const syntax =
  'One scenario per line. Prefix adversarial-only scenarios with edge:. Separate steps with |. Use available Button name, click Button name, fill Label = value, upload Label = fixture.txt, reload, see Visible text, absent Text, ocr Text, image Template, click-image Template, api GET /path, status 200 or json /field = true. Use outcome CheckName TestReference for an approved integration. End with available, see, absent, ocr, image, outcome, status or json.';
// Recognize PIN as an identifier component, including camel case and
// common flattened field names. Keep in sync with IdentityCheck.cs.
const pinComponent = /(?:^|[^a-zA-Z]|(?<=[a-z])(?=P))[Pp][Ii][Nn](?=$|[^a-zA-Z]|[A-Z][a-z])/;
// Discovery providers preserve Unicode dash punctuation in AutomationIds and
// labels. Treat every dash spelling as a separator before credential checks so
// an MFA label cannot become a reviewed selector through typography alone.
const separator = '[_.\\p{Pd}\\u2212]';
const codeField = new RegExp(
  'cvv|cvc|(?:^|[^a-z]|security|card|payment|enter|confirm|txt|user|atm)pin(?:$|[^a-z]|code|number|entry|input|field|box|edit|value|text)|(?:one' + separator + '?time|verification|authenticator|recovery|security|2fa|mfa)' + separator + '?code',
  'iu',
);
export const credentialCode = { test: value => pinComponent.test(value) || codeField.test(value) };
export const sensitiveIdentifier = {
  test: value => /pass|token|secret|credential|otp|key/i.test(value) || credentialCode.test(value),
};
export const sensitiveLabel = label => sensitiveIdentifier.test(label) || sensitiveIdentifier.test(String(label ?? '').replace(/\s/g, ''));

// Migration readiness and local planning must recognize the same requirements.
export function normalizeRequirementLine(line) {
  return line.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim();
}

export function requirementBody(line) {
  return line.replace(/^(?:as [a-zA-Z0-9_.-]+:\s*)?(?:edge:\s*)?/i, '');
}

export function requirementLines(text, kind) {
  return text.split('\n').map(normalizeRequirementLine).filter(Boolean).map((line) => {
    const body = requirementBody(line);
    if (/^(?:api GET|outcome|exact-name|exact-button-text|exact-tab-selection|available|click|choose|fill|see|absent|ocr|image|click-image) |^reload(?:\s*\||$)/i.test(body))
      return line;
    // Keep ordinary requirements like "Submit the form" as text.
    if (kind === 'windows' && (/^(verified-exit|select-item|set-check|set-radio) /i.test(body) ||
        windowsAction(body.split('|', 1)[0].trim()))) return line;
    return `see ${line}`;
  });
}

export function splitScenario(line) {
  const prefix = line.match(/^as ([a-zA-Z0-9_.-]+):\s*/);
  if (prefix) line = line.slice(prefix[0].length);
  const edge = /^edge:\s*/i.test(line);
  const steps = line
    .replace(/^edge:\s*/i, '')
    .split('|')
    .map((part) => part.trim());
  return { steps, edge, profile: prefix?.[1] };
}

// Live observations can revoke readiness. Only verification can grant it.
export function observeWindowsBackend(app, backend) {
  if (app?.kind !== 'windows' || !app.remote || app.backend === backend) return;
  if (backend === 'uia2') app.backend = backend;
  else delete app.backend;
}

// A live provider can prove support, but a plan cannot assume UIA2 exposes
// the required tab item properties. Keep target-independent imports portable.
export function tabPlanIssue(steps, app) {
  if (!app || !steps.some((step) => step.startsWith('exact-tab-selection '))) return '';
  if (app.kind !== 'windows') return 'Select a Windows UIA3 target for exact tab selection.';
  if (app.backend === 'uia2')
    return 'UIA2 may omit required tab properties. Select a UIA3 target for exact tab selection.';
  if (app.remote && app.backend !== 'uia3')
    return 'Remote Windows backend unknown. Verify a UIA3 runner for exact tab selection.';
  return '';
}

// One indivisible terminal operation. The row ordinal keeps identical approved
// iterations distinct without putting data values into plans or reports.
export function exitSpec(step) {
  const match = typeof step === 'string' && step.length <= 250 &&
    /^verified-exit ([\w.-]{1,80}) @id:([\w.-]{1,80}) within ([1-9]|[12]\d|30)s row ([1-9]\d?|100)$/.exec(step);
  if (match && !sensitiveIdentifier.test(match[2]))
    return { target: 'app:' + match[1], name: match[2], seconds: Number(match[3]), row: Number(match[4]) };
}

// Generate the only accepted coverage statements from structured locations.
export function exitTrace(at, rows, seconds) {
  return [
    at(3) + ' Original local row count unknown. Imported synthetic rows: ' +
      rows + '. No historical data or identity variation replayed.',
    at(5) + ' through ' + at(10) + ' One fresh launch per reviewed synthetic row. No local sheet traversal.',
    at(6) + ' Replace helper with verified existing Windows sign-in.',
    at(7) + ' Request graceful close of the mapped disposable window.',
    at(8) + ' Independently require window disappearance and process exit within ' + seconds + 's.',
    at(11) + ' Logging omitted. No evidence from logging or cleanup.',
  ];
}

function reviewedTrace(root, map, scenario, spec) {
  const path = value => value.length <= 512 && value.split('/').every(part =>
    /^[\p{L}\p{N}_()[\]. -]{1,255}$/u.test(part) && !/^[ .]|[ .]$/.test(part));
  const script = value => path(value) && /\/script\.mts$/i.test(value);
  const call = /^([^:]+):([1-9]\d{0,6}) RunAction$/.exec(map[0]);
  if (!call || call[1] !== root || !script(root) || map.length < 8) return;
  const prefix = root + ':' + call[2] + ' mapped via ';
  for (const link of map.slice(1, -7)) {
    if (!link.startsWith(prefix)) return;
    const alias = link.slice(prefix.length);
    if (alias === 'reviewed alias' || alias === 'ActionInfo metadata') continue;
    const descriptor = /^([^:]+\.usr):[1-9]\d{0,6} automatic alias$/i.exec(alias);
    if (!descriptor || !path(descriptor[1])) return;
  }
  const trace = map.slice(-7);
  const action = trace[0].split(':')[0];
  if (!script(action) || action.toLowerCase() === root.toLowerCase()) return;
  const count = /Imported synthetic rows: ([1-9]\d?|100)\./.exec(trace[0])?.[1];
  if (!count || Number(count) < spec.row) return;
  const number = line => Number(/^[^:]+:([1-9]\d{0,6}) /.exec(line)?.[1]);
  const positions = { 3: number(trace[0]), 5: number(trace[1]), 6: number(trace[2]),
    7: number(trace[3]), 8: number(trace[4]), 10: number(trace[1].split(' through ').at(-1)),
    11: number(trace[5]) };
  // Blank and comment lines can increase the offset between consecutive statements.
  let previous = 1;
  for (const [index, line] of Object.entries(positions)) {
    const offset = line - Number(index);
    if (!Number.isInteger(offset) || offset < previous) return;
    previous = offset;
  }
  const at = i => action + ':' + positions[i];
  const expected = [...exitTrace(at, count, spec.seconds), at(6) + ' ' + scenario];
  if (expected.every((line, i) => line === trace[i])) return Number(count);
}

// Operator-reviewed annotations only. These never supply executable steps,
// authentication settings or evidence of a successful assertion.
export function exitMigration(script, entries) {
  if (entries === undefined) return undefined;
  const lines = script.split('\n').map(line => line.trim()).filter(Boolean);
  if (!Array.isArray(entries) || !entries.length || entries.length !== lines.length || entries.length > 16)
    return null;
  if (exitBatchIssue(lines.map(splitScenario))) return null;
  const result = [];
  const safeLine = value => typeof value === 'string' && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
  for (const [index, scenario] of lines.entries()) {
    const entry = entries[index];
    const { profile, steps } = splitScenario(scenario);
    const spec = exitSpec(steps[0]);
    if (!spec || !profile || profile.length > 80 || scenario !== 'as ' + profile + ': ' + steps[0] ||
        entry?.scenario !== scenario || !safeLine(entry.source) ||
        !entry.source.endsWith(' · row ' + spec.row) || !Array.isArray(entry.sourceMap) ||
        entry.sourceMap.length > 16 || !entry.sourceMap.every(safeLine)) return null;
    const root = entry.source.slice(0, entry.source.lastIndexOf(' · row '));
    const importedRows = reviewedTrace(root, entry.sourceMap, scenario, spec);
    // Iterations of one imported loop share every link and coverage statement.
    if (!importedRows || (index && (result[0].sourceMap.length !== entry.sourceMap.length ||
        entry.sourceMap.slice(0, -1).some((line, i) => result[0].sourceMap[i] !== line)))) return null;
    result.push({ source: entry.source, scenario, sourceMap: [...entry.sourceMap],
      originalRows: null, importedRows, approvedRows: entries.length, row: spec.row });
  }
  return result;
}

// Inspect the source before target-specific conversion can add a "see" prefix.
export function hasExitRequirement(text) {
  return typeof text === 'string' && text.split(/[\r\n]/).some(line =>
    requirementBody(normalizeRequirementLine(line)).split('|').some(step => /^\s*verified-exit\s/i.test(step)));
}

// Advisor summaries can embed a command inside JSON, a failure or a decision prompt.
export function hasExitContext(text) {
  return typeof text === 'string' && /verified-exit/i.test(text) &&
    (hasExitRequirement(text) || /as\s+[\w.-]+:\s*(?:edge:\s*)?verified-exit\b|verified-exit\s+[\w.-]+\s+@id:/i.test(text));
}

export function hasExitStep(script) {
  return typeof script === 'string' && script.split('\n').some(line =>
    splitScenario(line.trim()).steps.some(step => step.startsWith('verified-exit ')));
}

export function exitBatchIssue(scenarios, mode = 'standard') {
  if (!scenarios.some(s => s.steps[0].startsWith('verified-exit '))) return '';
  const rows = new Set();
  const first = exitSpec(scenarios[0].steps[0]);
  for (const { steps, profile } of scenarios) {
    const spec = exitSpec(steps[0]);
    if (mode !== 'standard' || !spec || !first || spec.target !== first.target || spec.name !== first.name ||
        spec.seconds !== first.seconds || !profile || profile !== scenarios[0].profile || rows.has(spec.row))
      return 'Run reviewed exits separately in standard mode with one identity, one mapping and unique rows.';
    rows.add(spec.row);
  }
  return '';
}

export function exitIssue({ steps, edge, profile }, app) {
  if (!steps.some(step => step.startsWith('verified-exit '))) return '';
  const spec = exitSpec(steps[0]);
  if (!spec || steps.length !== 1 || edge || !profile || app?.kind !== 'windows' ||
      spec.target !== app.target || !app.profiles?.some(p => p.id === profile && p.method === 'existing'))
    return 'Use one reviewed Windows exit with the mapped target and an explicit existing sign-in profile.';
  return '';
}

export function validStep(step, app) {
  if (exitSpec(step)) return !app || app.kind === 'windows';
  if (typeof step === 'string' && /^(select-item|set-check|set-radio) /.test(step)) {
    const match = /^(select-item|set-check|set-radio) (@id:[\w.-]{1,80}|@scope:[\w.-]{1,80}(?:\/[\w.-]{1,80}){1,8}) = ([\w.-][\w .-]{0,98})$/.exec(step);
    return (!app || app.kind === 'windows') && step.length <= 250 && step.trim() === step &&
      !!match && !sensitiveIdentifier.test(match[2]) &&
      (match[1] === 'select-item' || match[3] === 'ON' || (match[1] === 'set-check' && match[3] === 'OFF'));
  }
  // Migration validates Windows paths before a target is selected.
  const windowsSyntax = !app || app.kind === 'windows';
  if (windowsSyntax && typeof step === 'string' && /^available\s+@scope:/.test(step)) return false;
  if (windowsSyntax && typeof step === 'string' && /^(?:click|fill|exact-[\w-]+)\s+@scope:/.test(step)) {
    if (step.length > 250 || step.trim() !== step) return false;
    const match = /^(click|fill|exact-name|exact-button-text|exact-tab-selection) @scope:([\w.-]{1,80}(?:\/[\w.-]{1,80}){1,8})(?: = ([\w.-][\w .-]*))?$/.exec(step);
    return !!match && !sensitiveIdentifier.test(match[2]) && (match[1] === 'click' ? !match[3] : !!match[3]);
  }
  if (typeof step === 'string' && /^exact-(?:name|button-text|tab-selection) /.test(step))
    return (!app || app.kind === 'windows') && step.length <= 250 &&
      /^exact-(?:name|button-text|tab-selection) @id:[\w.-]+ = [\w.-][\w .-]*$/.test(step) && step.trim() === step;
  if (typeof step === 'string' && /^(shortcut|submit|activate-fill) /.test(step))
    return (!app || app.kind === 'windows') && !!windowsAction(step);
  if (typeof step === 'string' && step.startsWith('outcome ')) {
    const match =
      /^outcome ([A-Za-z0-9][A-Za-z0-9_.-]{0,79}) (?:[A-Za-z0-9][A-Za-z0-9_.-]{0,79}|\{\{caseId\}\})$/.exec(
        step,
      );
    return !!match && (!app || !!app.outcomes?.some((r) => r.name === match[1]));
  }
  if (typeof step === 'string' && step.startsWith('choose ')) {
    const choices = step.slice(7).split(' / ');
    return (
      (!app || app.kind === 'windows' || (['web', 'electron'].includes(app.kind) && !app.remote)) &&
      step.length <= 250 &&
      choices.length >= 2 &&
      choices.length <= 6 &&
      new Set(choices).size === choices.length &&
      choices.every(
        (label) => (!windowsSyntax || !label.startsWith('@scope:')) &&
          !label.includes('{{') && label && label === label.trim() && !/[|\r\n\0]/.test(label),
      )
    );
  }
  if (typeof step === 'string' && step.startsWith('json ')) {
    const match = /^json (\/[A-Za-z0-9_~./-]*) = (.+)$/.exec(step);
    if (!match || step.length > 250 || /[|\r\n\0]/.test(step) || /~(?![01])/.test(match[1])) return false;
    try {
      const value = JSON.parse(match[2]);
      return value === null || ['string', 'number', 'boolean'].includes(typeof value) || Array.isArray(value);
    } catch {
      return false;
    }
  }
  if (
    typeof step !== 'string' ||
    step.length > 250 ||
    /^fill [^=]*(?:password|passcode|passphrase|secret|api[ _-]?key|access token|one.time code|(?:verification|authenticator|recovery|security|2fa|mfa) code|\botp\b)[^=]* = /i.test(
      step,
    ) ||
    /[|\r\n\0]/.test(step) ||
    !/^(reload|status [1-5][0-9]{2}|api GET \/[A-Za-z0-9._~!$&'()*+,;=:@/%?-]*|(?:available|click|see|absent|ocr) \S.*|(?:fill|upload) .+ = .+|(?:click-image|image) [A-Za-z0-9_.-]+)$/.test(
      step,
    )
  )
    return false;
  if (app && step === 'reload' && !['web', 'electron'].includes(app.kind)) return false;
  if (app && /^(click-image|image) /.test(step)) return app.templates?.includes(step.split(' ')[1]) ?? false;
  return true;
}
