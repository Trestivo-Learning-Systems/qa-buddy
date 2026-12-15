import { expand } from './library.js';

const normal = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/\s*\|\s*/g, '|')
    .replace(/\s+/g, ' ')
    .trim();
const highImpact =
  /\b(pay(ment)?|checkout|orders?|refund|transfer|price|total|delete|access|permissions?|admin|login|sign in|password|billing|balance|purchase)\b/i;
export function latestTests(tests) {
  const latest = new Map();
  for (const test of tests) {
    if (!latest.has(test.id) || latest.get(test.id).revision < test.revision) latest.set(test.id, test);
  }
  return [...latest.values()];
}

export function gapsFor({
  script = '',
  docs = '',
  profiles = [],
  mode,
  target,
  kind,
  campaigns = [],
  library = [],
}) {
  const lines = script
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const active = lines.filter((s) => mode !== 'standard' || !/^(as [\w.-]+:\s*)?edge:/i.test(s));
  const covered = new Set(active.map(normal));
  const candidates = new Map();
  function add(key, score, title, reason, proposal = '') {
    if (proposal && covered.has(normal(proposal))) return;
    const prior = candidates.get(key);
    if (!prior || prior.score < score) candidates.set(key, { key, score, title, reason, proposal });
  }
  const text = active.join('\n');
  const sameRoles = (item) => [...(item.profiles || [])].sort().join(',') === [...profiles].sort().join(',');
  const relevant = (item) => item.target === target && sameRoles(item);
  const applicable = (line) => mode !== 'standard' || !/^(as [\w.-]+:\s*)?edge:/i.test(line);
  for (const campaign of campaigns.filter(relevant)) {
    for (const result of campaign.results || []) {
      for (const failure of result.failures || []) {
        const line = (campaign.script || '')
          .split('\n')
          .find(
            (line) =>
              (!line.startsWith('as ') || failure.project?.endsWith(' · ' + line.split(':')[0].slice(3))) &&
              normal(line.replace(/^(as [\w.-]+:\s*)?(edge:\s*)?/i, '')) === normal(failure.title),
          );
        if (line && applicable(line))
          add(
            'case:' + normal(line),
            98,
            'Retest a previous failure',
            'A prior round failed on this target. The scenario is missing from this plan.',
            line,
          );
      }
    }
  }
  for (const profile of profiles) {
    if (!active.some((line) => !line.startsWith('as ') || line.startsWith('as ' + profile + ':')))
      add(
        'role:' + profile,
        100,
        'Cover the ' + profile + ' role',
        'No active scenario runs as this identity. Check restricted access and permitted actions.',
      );
  }
  for (const raw of docs.split('\n').slice(0, 64)) {
    const requirement = raw.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim();
    if (!requirement || active.some((s) => normal(s).includes(normal(requirement)))) continue;
    const scripted =
      /^(as [\w.-]+:\s*)?(edge:\s*)?(click|fill|see|available|absent|ocr|image|api|upload|reload)\b/i.test(
        requirement,
      );
    add(
      'case:' + normal(requirement),
      highImpact.test(requirement) ? 96 : 76,
      'Check an unmatched requirement',
      'No matching scenario text for “' + requirement.slice(0, 200) + '”. Confirm the expected outcome.',
      scripted && applicable(requirement) ? requirement : '',
    );
  }
  if (profiles.length > 1 && !active.some((line) => /^as [\w.-]+:.*\babsent /i.test(line)))
    add(
      'access',
      95,
      'Verify access boundaries',
      'Check that a restricted role cannot see an administrator-only control.',
    );
  if (
    /\bclick (place order|pay|submit order|purchase|transfer|checkout)\b/i.test(text) &&
    !active.some((line) => /duplicate|already (paid|submitted)|only once/i.test(line))
  )
    add(
      'duplicate',
      94,
      'Prevent duplicate transactions',
      'In a disposable sandbox, verify that retrying a submission produces only one transaction.',
    );
  if (
    /\b(cart|checkout|price|total|order|pay(ment)?|purchase|refund|transfer)\b/i.test(text) &&
    !/\bsee [^|\n]*(?:[$€£]\s*\d|\d+\.\d{2})/i.test(text)
  )
    add(
      'amount',
      92,
      'Verify the final amount',
      'Check a known total after quantity, discount or tax changes. A confirmation alone cannot verify the amount.',
    );
  for (const item of latestTests(library).filter(relevant)) {
    for (const line of expand(item.script, item.data)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (applicable(line))
        add(
          'case:' + normal(line),
          highImpact.test(line) ? 89 : 52,
          'Reuse a saved scenario',
          item.name + ' · v' + item.revision + ' covers a path omitted from this plan.',
          line,
        );
    }
  }
  if (
    active.length &&
    active.every((line) => /^(as [\w.-]+:\s*)?(edge:\s*)?(see|absent) /i.test(line) && !line.includes('|'))
  )
    add(
      'journey',
      70,
      'Exercise the main workflow',
      'The plan checks only visible text. Complete the primary task and assert its outcome.',
    );
  for (const line of active) {
    const save = line
      .split('|')
      .find((step) => /\bclick (save|create|update|submit|register)\b/i.test(step))
      ?.trim();
    if (
      save &&
      ['web', 'electron'].includes(kind) &&
      !/\breload\b/i.test(line) &&
      !active.some((other) => other.includes(save) && /\breload\b/.test(other))
    )
      add(
        'persist',
        88,
        'Verify saved data after refresh',
        'Reload or reopen the record and check a persisted field. A success message alone can disappear.',
      );
    const available = line.match(/(?:^|\|\s*|:\s*)available (.+)$/i);
    if (
      available &&
      !active.some((s) =>
        normal(s)
          .split('|')
          .some(
            (step) => step.replace(/^(as [\w.-]+:\s*)?(edge:\s*)?/, '') === 'click ' + normal(available[1]),
          ),
      )
    )
      add(
        'action:' + normal(available[1]),
        highImpact.test(available[1]) ? 87 : 55,
        'Exercise ' + available[1],
        'Availability is covered. Verify what happens after activation.',
      );
  }
  if (/\bfill /i.test(text) && !/invalid|required|reject|error|too long|out of range/i.test(text))
    add(
      'validation',
      84,
      'Reject invalid input',
      'Try an invalid or boundary value and check for a validation message and no saved record.',
    );
  if (lines.length !== active.length)
    add(
      'inactive',
      81,
      'Run skipped edge cases',
      'Standard coverage skips edge scenarios. Choose both modes in setup to include them.',
    );
  return [...candidates.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key)).slice(0, 5);
}
