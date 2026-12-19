export const assertion = /^(exact-name|exact-button-text|exact-tab-selection|available|see|absent|ocr|image|status|json|outcome) /;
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
    if (kind === 'windows' && (/^(select-item|set-check|set-radio) /i.test(body) ||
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

export function validStep(step, app) {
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
