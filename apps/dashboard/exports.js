// Browser and Node share the same serializers. Portable run exports exclude artifact paths,
// stacks, session data and attachment bytes. Scenario names can still contain test data.
export const clean = (value) =>
  String(value ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .toWellFormed();
const escape = (value) =>
  clean(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const seconds = (value) => (Number(value || 0) / 1000).toFixed(3);
const duration = (value) =>
  Number(value) >= 60000
    ? (Number(value) / 60000).toFixed(1) + ' min'
    : (Number(value) / 1000).toFixed(2) + ' s';
const failure = (test) =>
  ['unexpected_failure', 'unexpected_pass'].includes(test.outcome) ||
  (!test.outcome && ['failed', 'timedOut', 'interrupted'].includes(test.status));
const describeChange = (kind) =>
  ({ new_failure: 'New failure', persistent_failure: 'Still failing', fixed: 'Recovered' })[kind] || kind;
export function csv(rows) {
  return (
    '\ufeff' +
    rows
      .map((row) =>
        row
          .map((value) => {
            const text = clean(value);
            const safe = /^\s*[=+@\-\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text) ? "'" + text : text;
            return '"' + safe.replaceAll('"', '""') + '"';
          })
          .join(','),
      )
      .join('\r\n') +
    '\r\n'
  );
}
export function junit({ run, tests }) {
  const failed = tests.filter(failure).length;
  const skipped = tests.filter((t) => t.status === 'skipped').length;
  const attrs =
    'tests="' +
    tests.length +
    '" failures="' +
    failed +
    '" errors="0" skipped="' +
    skipped +
    '" time="' +
    seconds(run.duration_ms) +
    '"';
  const cases = tests.map((t) => {
    const message = escape(t.error_message || t.status);
    const outcome = failure(t)
      ? '<failure type="' + escape(t.status) + '" message="' + message + '">' + message + '</failure>'
      : t.status === 'skipped'
        ? '<skipped/>'
        : '';
    return (
      '<testcase classname="' +
      escape(t.project || run.project) +
      '" name="' +
      escape(t.title) +
      '" time="' +
      seconds(t.duration_ms) +
      '">' +
      outcome +
      (t.retries ? '<system-out>Retries: ' + Number(t.retries) + '</system-out>' : '') +
      '</testcase>'
    );
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites ' +
    attrs +
    '><testsuite name="' +
    escape(run.project) +
    '" ' +
    attrs +
    '>' +
    cases.join('\n') +
    '</testsuite></testsuites>'
  );
}

export function comparisonText({ previous, summary, filters }) {
  if (filters.days === 'all') return '';
  if (!previous || previous.pass_rate == null)
    return 'No scored checks in the previous ' + filters.days + ' days.';
  const delta =
    summary.pass_rate == null ? null : Math.round((summary.pass_rate - previous.pass_rate) * 10) / 10;
  return (
    'Previous ' +
    filters.days +
    ' days · ' +
    previous.pass_rate +
    '% across ' +
    previous.scored +
    ' scored checks' +
    (delta === null
      ? ''
      : delta === 0
        ? ' · Unchanged'
        : ' · ' + (delta > 0 ? 'Up ' : 'Down ') + Math.abs(delta) + ' percentage points')
  );
}
function portable(data) {
  if (!data.run) return data;
  const { run, campaign, baseline, tests, attempts } = data;
  const check = ({
    id,
    test_key,
    title,
    project,
    status,
    expected_status,
    outcome,
    quality,
    duration_ms,
    retries,
    flaky,
    error_message,
    steps,
  }) => ({
    id,
    test_key,
    title,
    project,
    status,
    expected_status,
    outcome,
    quality,
    duration_ms,
    retries,
    flaky,
    error_message,
    steps,
  });
  return {
    run,
    campaign,
    baseline: baseline ? { run: baseline.run, tests: baseline.tests.map(check) } : null,
    tests: tests.map(check),
    attempts,
  };
}
export function spreadsheet(data) {
  if (data.run)
    return csv([
      [
        'Run ID',
        'Project',
        'Target',
        'Round',
        'Started',
        'Lane / role',
        'Check',
        'Actual result',
        'Assessment',
        'Expected status',
        'Duration (ms)',
        'Retries',
        'Flaky',
        'Failed step',
        'Error',
      ],
      ...data.tests.map((t) => [
        data.run.id,
        data.run.project,
        data.campaign?.target,
        data.campaign?.round,
        data.run.started_at,
        t.project,
        t.title,
        t.status,
        t.outcome || t.status,
        t.expected_status,
        t.duration_ms,
        t.retries,
        t.flaky,
        t.steps?.find((s) => s.status === 'failed')?.step,
        failure(t) ? t.error_message : '',
      ]),
    ]);
  return csv([
    [
      'Run ID',
      'Started',
      'Project',
      'Target',
      'Campaign ID',
      'Mode',
      'Outcome',
      'Checks',
      'Passed',
      'Failed',
      'Skipped',
      'Flaky',
      'Duration (ms)',
    ],
    ...data.runs.map((r) => [
      r.runId,
      r.startedAt,
      r.project,
      r.target,
      r.campaignId,
      r.mode,
      r.status,
      r.total,
      r.passed,
      r.failed,
      r.skipped,
      r.flaky,
      r.durationMs,
    ]),
  ]);
}
const table = (title, columns, rows) =>
  !rows.length
    ? ''
    : '<h2>' +
      escape(title) +
      '</h2><table><thead><tr>' +
      columns.map((c) => '<th>' + escape(c) + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows.map((row) => '<tr>' + row.map((v) => '<td>' + escape(v) + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>';

export function briefing(data, now = new Date()) {
  const { run, campaign, summary, filters } = data;
  const s = run || summary;
  const scored = s.passed + s.failed;
  const title = run ? run.project : 'Quality overview';
  const subtitle = run
    ? [
        run.started_at,
        run.id,
        campaign?.target,
        campaign && 'Round ' + campaign.round,
        campaign?.delivery,
        campaign?.receipt,
      ]
        .filter(Boolean)
        .join(' · ')
    : [
        filters.days === 'all' ? 'All history' : 'Last ' + filters.days + ' days',
        filters.project || 'All projects',
        filters.target || 'All targets',
        s.runs + ' runs',
      ].join(' · ');
  const metrics = [
    ['Pass rate', scored ? ((100 * s.passed) / scored).toFixed(1) + '%' : '—'],
    ['Passed', s.passed],
    ['Failed', s.failed],
    ['Skipped', s.skipped ?? s.checks - scored],
    ['Flaky', s.flaky],
    ['Run time', duration(s.duration_ms)],
  ];
  let body;
  if (run) {
    const failed = data.tests.filter(failure);
    const prior = data.baseline;
    body =
      '<h2>' +
      escape(
        run.status === 'incomplete'
          ? 'No completed checks'
          : failed.length
            ? 'Investigate failed checks'
            : s.flaky
              ? 'Review checks that needed retries'
              : 'No failed checks',
      ) +
      '</h2>' +
      '<p>' +
      escape(
        prior
          ? 'Previous run ' +
              prior.run.id +
              ' · ' +
              prior.run.passed +
              ' passed, ' +
              prior.run.failed +
              ' failed.'
          : 'No comparable earlier run.',
      ) +
      '</p>' +
      table(
        'Failure details',
        ['Lane / role', 'Scenario', 'Failed step', 'Diagnostic'],
        failed.map((t) => [
          t.project,
          t.title,
          t.steps?.find((e) => e.status === 'failed')?.step,
          t.error_message,
        ]),
      ) +
      table(
        'All checks',
        ['Lane / role', 'Scenario', 'Result', 'Retries', 'Time'],
        data.tests.map((t) => [
          t.project,
          t.title,
          t.flaky ? 'Passed on retry' : t.outcome || t.status,
          t.retries,
          duration(t.duration_ms),
        ]),
      ) +
      table(
        'Step timing',
        ['Lane / role', 'Scenario', 'Step', 'Result', 'Time'],
        data.tests.flatMap((t) =>
          (t.steps || []).map((e) => [
            t.project,
            t.title,
            e.step,
            e.healed ? e.status + ' · Auto-healed by stable ID' : e.status,
            e.status === 'notRun' ? '—' : duration(e.durationMs),
          ]),
        ),
      );
  } else {
    body =
      '<p>' +
      escape(comparisonText(data)) +
      (data.recovery?.affected
        ? '<br>' +
          escape(
            data.recovery.recovered +
              ' of ' +
              data.recovery.affected +
              ' failing campaigns had a passing retest in this period. ' +
              data.recovery.repeated +
              ' failed more than once.',
          )
        : '') +
      '</p>' +
      table(
        'Campaigns needing attention',
        ['Campaign', 'Target', 'State', 'Round'],
        data.actions.map((a) => [a.name, a.target, a.status, a.round]),
      ) +
      table(
        'Recent changes',
        ['Check', 'Outcome', 'Run', 'Previous run'],
        data.regressions.map((r) => [r.title, describeChange(r.kind), r.runId, r.priorRunId]),
      ) +
      table(
        'Coverage by lane and role',
        ['Lane / role', 'Checks', 'Passed', 'Failed', 'Retries needed'],
        data.lanes.map((l) => [l.lane, l.checks, l.passed, l.failed, l.retried]),
      ) +
      table(
        'Frequent failures',
        ['Check', 'Failures', 'Executions', 'Run'],
        data.hotspots.map((t) => [t.title, t.failures, t.occurrences, t.runId]),
      ) +
      table(
        'Passed on retry',
        ['Check', 'Affected runs', 'Runs', 'Rate'],
        data.flaky.map((t) => [t.testKey, t.flaky_runs, t.runs, t.flake_rate + '%']),
      ) +
      table(
        'Slowest checks',
        ['Check', 'Samples', 'Mean time'],
        data.slow.map((t) => [t.title, t.samples, duration(t.avg_ms)]),
      ) +
      table(
        'Daily results',
        ['Date', 'Runs', 'Passed', 'Failed', 'Skipped', 'Flaky'],
        data.trends.map((t) => [t.day, t.runs, t.passed, t.failed, t.skipped, t.flaky]),
      ) +
      table(
        'Most recent runs · ' + data.runs.length + ' of ' + s.runs,
        ['Project', 'Started', 'Result', 'Passed', 'Failed', 'Duration'],
        data.runs.map((r) => [r.project, r.startedAt, r.status, r.passed, r.failed, duration(r.durationMs)]),
      );
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>${escape(title)} · JCA QA Buddy</title>
  <style>*{box-sizing:border-box}body{margin:auto;max-width:1090px;padding:4%;font:15px/1.55 system-ui;color:#153c3c;overflow-wrap:anywhere}header{border-top:6px solid #166b75;padding:20px 0}b{color:#166b75;letter-spacing:.09em;font-size:12px}h1{font-size:2.4em;margin:8px 0;line-height:1.1}h2{margin:36px 0 8px;break-after:avoid}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px}div{background:#eef6f4;padding:14px;border-radius:8px}strong{display:block;font-size:1.55em}table{border-collapse:collapse;font-size:13px;width:100%;table-layout:fixed}th,td{border-bottom:1px solid #cbd9d7;padding:8px;text-align:left;vertical-align:top}th{background:#f5f1e8}tr{break-inside:avoid}small,footer{color:#466368}footer{margin-top:40px;padding:12px 0;border-top:1px solid}@media print{body{padding:0;font-size:11pt}table{font-size:9pt}main{grid-template-columns:repeat(3,1fr)}}@media screen and (max-width:600px){table{display:block;overflow:auto;table-layout:auto}td,th{min-width:95px}}</style>
  <header><b>JAMES CLOUD ADVISORY &nbsp; / &nbsp; QA BUDDY</b><h1>${escape(title)}</h1>${escape(subtitle)}</header>
  <main>${metrics.map(([key, value]) => '<div>' + escape(key) + '<strong>' + escape(value) + '</strong></div>').join('')}</main>
  <small>Pass rate excludes skipped checks. Flaky checks passed after a failed attempt. Run time includes setup and waits.</small>
  ${body}<footer>Generated ${escape(now.toISOString())} · JCA QA Buddy · Trestivo Learning Systems LLC</footer></html>`;
}

function downloads(data) {
  const group = document.createElement('div');
  group.className = 'export-group';
  const formats = [
    ['HTML', 'html', 'text/html', briefing],
    ['CSV', 'csv', 'text/csv', spreadsheet],
    ['JSON', 'json', 'application/json', (data) => JSON.stringify(portable(data), null, 2)],
  ];
  if (data.run) formats.push(['JUnit XML', 'xml', 'application/xml', junit]);
  for (const [title, ext, mime, serialize] of formats) {
    const button = document.createElement('button');
    button.className = 'light';
    button.type = 'button';
    button.textContent = '↓ ' + title;
    button.setAttribute('aria-label', 'Download ' + title);
    if (!data.run && ext === 'csv') button.title = 'Latest ' + data.runs.length + ' filtered runs';
    button.onclick = () => {
      const url = URL.createObjectURL(new Blob([serialize(data)], { type: mime + ';charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download =
        'qa-buddy-' +
        (data.run?.id || 'overview-' + new Date().toISOString().slice(0, 10)).replace(/[^a-z0-9_.-]/gi, '-') +
        '.' +
        ext;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    };
    group.append(button);
  }
  return group;
}
export const exportButtons = downloads;
export const runExportButtons = downloads;
