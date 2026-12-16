import { apiBase, preferences } from './scope.js';
import { comparisonText, exportButtons, spreadsheet } from './exports.js';

const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const percent = (value) =>
  value == null ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%';
const number = (value) => new Intl.NumberFormat().format(Number(value) || 0);
const duration = (ms) => {
  const value = Math.max(0, Number(ms) || 0);
  return value >= 60000
    ? `${(value / 60000).toFixed(1)} min`
    : `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)} sec`;
};
const label = (value) =>
  String(value || '')
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());

const saved = (() => {
  try {
    return JSON.parse(preferences.getItem('qa-buddy-report-filter') || '{}');
  } catch {
    return {};
  }
})();
const state = { days: saved.days || '30', target: saved.target || '', project: saved.project || '' };

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function valueAt(item, ...names) {
  for (const name of names) if (item?.[name] !== undefined && item?.[name] !== null) return item[name];
  return 0;
}

function metric(name, value, note, tone = '') {
  return `<article class="report-metric ${tone}"><small>${escape(name)}</small><strong>${escape(value)}</strong><span>${escape(note)}</span></article>`;
}

function chart(trend) {
  const values = rows(trend);
  if (!values.length) return '<div class="report-empty">No completed runs in this period yet.</div>';
  const maximum = Math.max(1, ...values.map((v) => v.checks));
  const idx = values.length - 1;
  return `<div class="report-chart" aria-label="Checks on active days">${values
    .map((v, i) => {
      const hint = dayDescription(v);
      const pct = (n) => (100 * n) / Math.max(1, v.checks);
      return `<button type="button" data-day="${i}" aria-label="${escape(hint)}" aria-pressed="${i === idx}" class="report-bar" title="${escape(hint)}">
      <i style="height:${Math.max(3, (v.checks / maximum) * 100)}%"><b style="height:${pct(v.failed)}%"></b><u style="height:${pct(v.skipped)}%"></u></i>
      <small>${escape(v.day.slice(5))}</small></button>`;
    })
    .join(
      '',
    )}</div><output class="report-day" aria-live="polite">${escape(dayDescription(values[idx]))}</output>`;
}
function dayDescription(v) {
  return [v.day, v.runs + ' runs', v.passed + ' passed', v.failed + ' failed', v.skipped + ' skipped'].join(
    ' · ',
  );
}

function actionQueue(actions) {
  const list = rows(actions);
  if (!list.length)
    return '<div class="report-empty">No active release or sign-in action needs attention.</div>';
  return `<div class="report-actions">${list
    .map((item) => {
      const id = item.campaignId || item.id || item.campaign || '';
      const status = label(item.status || item.kind || 'attention');
      const title = item.name || item.campaignName || item.label || item.target || 'Campaign action';
      const message =
        item.error ||
        {
          auth_required: 'Complete sign-in on the runner, then resume.',
          waiting: 'Verify the repair after deployment.',
          failed: 'Inspect failed checks and plan a retest.',
          exhausted: 'Retest limit reached. Review the outstanding failures.',
          testing: 'Checks are running.',
          reporting: 'Preparing the report.',
        }[item.status] ||
        'Open the campaign to continue.';
      return `<a href="#detail/${encodeURIComponent(id)}" class="report-action"><span class="report-status">${escape(status)}</span><strong>${escape(title)}</strong><small>${escape(message)}</small><b>Open →</b></a>`;
    })
    .join('')}</div>`;
}

function changeList(changes, noBaseline) {
  const list = rows(changes);
  if (!list.length && !noBaseline)
    return '<div class="report-empty">No new, recurring or recovered failures among comparable checks.</div>';
  if (!list.length)
    return '<div class="report-empty">No comparable prior run yet. QA Buddy will identify new, fixed and persistent failures after another comparable run.</div>';
  return `<div class="report-changes">${list
    .slice(0, 8)
    .map((item) => {
      const kind = String(item.kind || item.status || 'changed').toLowerCase();
      const title = item.title || item.test || item.test_key || 'Scenario';
      const detail = item.detail || item.project || item.target || '';
      return `<a href="#result/${encodeURIComponent(item.runId)}/reports" class="report-change ${escape(kind)}"><b>${escape(label(kind))}</b><span>${escape(title)}</span><small>${escape(detail)} · Inspect →</small></a>`;
    })
    .join('')}</div>`;
}

function table(items, columns, empty) {
  if (!items.length) return `<div class="report-empty">${escape(empty)}</div>`;
  return `<div class="report-table"><table><thead><tr>${columns.map((column) => `<th>${escape(column.name)}</th>`).join('')}</tr></thead><tbody>${items
    .map((item) => `<tr>${columns.map((column) => `<td>${column.cell(item)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

async function downloadAllRuns() {
  const all = [];
  const filters = { ...state };
  let cursor = null;
  do {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
    query.set('limit', '5000');
    if (cursor) query.set('cursor', cursor);
    const response = await fetch(`${apiBase}/reports?${query}`);
    const page = await response.json();
    if (!response.ok) throw Error(page.error || 'Unable to prepare the complete CSV.');
    all.push(...page.runs);
    cursor = page.page?.nextCursor;
  } while (cursor);
  const url = URL.createObjectURL(new Blob([spreadsheet({ runs: all })], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `qa-buddy-runs-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function render(root, data) {
  const summary = data.summary || {};
  const total = Number(valueAt(summary, 'total', 'tests', 'checks')) || 0;
  const failed = Number(valueAt(summary, 'failed', 'failures')) || 0;
  const passed = Number(summary.passed) || 0;
  const health = summary.pass_rate;

  const breakdown = rows(data.breakdown || data.roles || data.lanes);
  const hotspots = rows(data.hotspots || data.failures);
  const slow = rows(data.slowest || data.slow);
  const runList = rows(data.runs);
  const targets = rows(data.filters?.targets || data.targets);
  const projects = rows(data.filters?.projects || data.projects);
  root.innerHTML = `
    <div class="report-hero">
      <div><b>JCA QA BUDDY &nbsp; / &nbsp; ${escape(state.days === 'all' ? 'ALL HISTORY' : 'LAST ' + state.days + ' DAYS')}</b><h1>Quality report</h1><p>${number(summary.runs)} runs · ${number(passed)} passed · ${number(failed)} failed · ${number(summary.skipped)} skipped</p>
      <p>${escape([state.project || 'All projects', state.target || 'All applications'].join(' · '))}</p><p class="report-prior">${escape(comparisonText(data))}</p></div>
      <div class="report-health" aria-label="Current quality health"><strong>${percent(health)}</strong><span>pass rate</span><small>${number(passed + failed)} checks scored</small></div>
    </div>
    <div class="report-tools"><button type="button" class="light" data-all-runs>↓ All runs CSV</button><small>Review test data before sharing. The overview loads ${runList.length.toLocaleString()} runs. All runs CSV fetches every matching page.</small></div><form class="report-filters" aria-label="Report filters">
      <label>Period<select name="days"><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="all">All history</option></select></label>
      <label>Application<select name="target"><option value="">All applications</option>${targets.map((item) => `<option value="${escape(item.value || item.target || item)}">${escape(item.label || item.target || item)}</option>`).join('')}</select></label>
      <label>Project<select name="project"><option value="">All projects</option>${projects.map((item) => `<option value="${escape(item.value || item.project || item)}">${escape(item.label || item.project || item)}</option>`).join('')}</select></label>
      <button type="submit">Refresh report</button><button type="button" class="light" data-report-print>Print / save PDF</button>
    </form>
    <section class="report-metrics" aria-label="Summary metrics">
      ${metric('Failed checks', number(failed), total ? 'Across all selected runs' : 'No results in this period', failed ? 'risk' : '')}
      ${metric('Skipped', number(summary.skipped), 'Excluded from pass rate')}
      ${metric('Flaky passes', number(summary.flaky), 'Passed after a failed attempt', summary.flaky ? 'warn' : '')}
      ${metric('First attempt', summary.first_scored ? percent((100 * summary.first_passed) / summary.first_scored) : '—', summary.first_scored ? `${number(summary.first_passed)} of ${number(summary.first_scored)} scored checks` : 'Attempt detail is unavailable')}
      ${metric('Campaigns', number(data.actions.length) + (data.actions.length === 40 ? '+' : ''), 'In the current queue')}
      ${metric('Run time', duration(summary.duration_ms), 'Combined wall time')}
    </section>
    ${data.recovery?.affected ? `<aside class="recovery-note"><strong>Repair follow-up</strong> ${number(data.recovery.recovered)} of ${number(data.recovery.affected)} failing campaigns passed a later round. ${number(data.recovery.repeated)} failed more than once. ${data.recovery.mean_seconds != null ? 'Mean time to passing retest · ' + duration(data.recovery.mean_seconds * 1000) : ''}<small>Includes only campaign rounds inside the selected period. A passing retest can still require release review.</small></aside>` : ''}
    <section class="report-grid top">
      <article class="report-card report-trend"><div class="report-title"><div><b>QUALITY OVER TIME</b><h2>Checks and failures</h2></div><span>Bars show total checks. Amber shows failures. Gray shows skips.</span></div>${chart(data.trends)}</article>
      <article class="report-card"><div class="report-title"><div><b>ACT NOW</b><h2>Campaign queue</h2></div><span>Current status across dates</span></div>${actionQueue(data.actions || data.queue)}</article>
    </section>
    <section class="report-grid">
      <article class="report-card"><div class="report-title"><div><b>CHANGE SINCE BASELINE</b><h2>What changed</h2></div><span>Latest comparable checks</span></div>${changeList(data.regressions, data.noBaseline)}</article>
      <article class="report-card"><div class="report-title"><div><b>IDENTITY & COVERAGE</b><h2>Results by role</h2></div><span>Includes Playwright projects</span></div>${table(
        breakdown,
        [
          {
            name: 'Identity / lane',
            cell: (i) => escape(i.label || i.lane || i.project || i.role || 'Guest'),
          },
          {
            name: 'Pass rate',
            cell: (i) =>
              i.pass_rate !== undefined
                ? percent(i.pass_rate)
                : percent(
                    (Number(valueAt(i, 'passed')) || 0) /
                      Math.max(1, Number(valueAt(i, 'total', 'checks')) || 0),
                  ),
          },
          {
            name: 'Result',
            cell: (i) =>
              `${number(valueAt(i, 'failed', 'failures'))} failed · ${number(valueAt(i, 'total', 'checks'))} checked`,
          },
        ],
        'No role or lane breakdown is available for these filters.',
      )}</article>
    </section>
    <section class="report-grid">
      <article class="report-card"><div class="report-title"><div><b>FAILURE HOTSPOTS</b><h2>Frequent failures</h2></div><span>Sorted by observed failure count</span></div>${table(
        hotspots.slice(0, 8),
        [
          {
            name: 'Scenario',
            cell: (i) =>
              `<a href="#result/${encodeURIComponent(i.runId)}/reports">${escape(i.title || i.testKey)}</a><small>${escape([i.suite, i.project].filter(Boolean).join(' · '))}</small>`,
          },
          { name: 'Failures', cell: (i) => number(valueAt(i, 'failed', 'failures', 'occurrences', 'count')) },
          {
            name: 'Latest evidence',
            cell: (i) =>
              i.runId
                ? `<a href="#result/${encodeURIComponent(i.runId)}/reports">Inspect →</a>`
                : escape(i.error || i.message || '—'),
          },
        ],
        'No failing checks in scope.',
      )}</article>
      <article class="report-card"><div class="report-title"><div><b>RUNNER EFFICIENCY</b><h2>Slowest checks</h2></div><span>Time includes retries where recorded</span></div>${table(
        slow.slice(0, 8),
        [
          {
            name: 'Scenario',
            cell: (i) =>
              `<a href="#result/${encodeURIComponent(i.runId)}/reports">${escape(i.title || i.testKey)}</a><small>${escape([i.suite, i.project].filter(Boolean).join(' · '))}</small>`,
          },
          {
            name: 'Average time',
            cell: (i) => duration(valueAt(i, 'avg_ms', 'durationMs', 'medianDurationMs', 'duration_ms')),
          },
          { name: 'Samples', cell: (i) => number(valueAt(i, 'samples', 'runs', 'count')) },
        ],
        'No timing history in scope.',
      )}</article>
    </section>
    <article class="report-card"><div class="report-title"><div><b>RELIABILITY</b><h2>Passed on retry</h2></div><span>Ranked by share of runs affected</span></div>${table(
      data.flaky.slice(0, 10),
      [
        {
          name: 'Check',
          cell: (t) =>
            `<a href="#result/${encodeURIComponent(t.runId)}/reports">${escape(t.title || t.testKey)}</a>`,
        },
        { name: 'Affected runs', cell: (t) => number(t.flaky_runs) + ' / ' + number(t.runs) },
        { name: 'Rate', cell: (t) => percent(t.flake_rate) },
      ],
      'No checks passed on retry in this selection.',
    )}</article>
    <section class="report-card report-runs"><div class="report-title"><div><b>RUN HISTORY</b><h2>Recent runs</h2></div><span>Open a run to inspect failures and saved artifacts.</span></div>${table(
      runList.slice(0, 12),
      [
        {
          name: 'Run',
          cell: (i) =>
            `<a href="#result/${encodeURIComponent(i.id || i.runId)}/reports">${escape(i.project || i.campaignName || i.name || i.id || 'Run')}</a>`,
        },
        {
          name: 'When',
          cell: (i) => escape(new Date(i.started_at || i.startedAt || Date.now()).toLocaleString()),
        },
        {
          name: 'Outcome',
          cell: (i) =>
            `${number(valueAt(i, 'passed'))}/${number(valueAt(i, 'total', 'checks'))} passed${valueAt(i, 'failed', 'failures') ? ' · ' + number(valueAt(i, 'failed', 'failures')) + ' failed' : ''}${i.metadata?.build ? ' · ' + escape(i.metadata.build) : ''}`,
        },
        { name: 'Duration', cell: (i) => duration(valueAt(i, 'duration_ms', 'durationMs')) },
      ],
      'No run evidence matches these filters.',
    )}</section>`;
  const form = root.querySelector('.report-filters');
  for (const bar of root.querySelectorAll('[data-day]')) {
    const selectDay = () => {
      root
        .querySelectorAll('[data-day]')
        .forEach((el) => el.setAttribute('aria-pressed', String(el === bar)));
      root.querySelector('.report-day').textContent = dayDescription(data.trends[bar.dataset.day]);
    };
    bar.addEventListener('focus', selectDay);
    bar.addEventListener('click', selectDay);
  }
  const lastBar = root.querySelector('[data-day]:last-child');
  if (lastBar) lastBar.parentElement.scrollLeft = lastBar.parentElement.scrollWidth;
  form.days.value = state.days;
  form.elements.namedItem('target').value = state.target;
  form.project.value = state.project;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    state.days = form.days.value;
    state.target = form.elements.namedItem('target').value;
    state.project = form.project.value;
    preferences.setItem('qa-buddy-report-filter', JSON.stringify(state));
    load(root);
  });
  root.querySelector('[data-report-print]').addEventListener('click', () => window.print());
  root.querySelector('[data-all-runs]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Preparing CSV…';
    try {
      await downloadAllRuns();
      button.textContent = '↓ All runs CSV';
    } catch (error) {
      button.textContent = error.message;
      setTimeout(() => (button.textContent = '↓ All runs CSV'), 3500);
    } finally {
      button.disabled = false;
    }
  });
  const controls = exportButtons?.(data);
  if (controls) root.querySelector('.report-tools').prepend(controls);
}

async function load(root) {
  root.setAttribute('aria-busy', 'true');
  root.innerHTML = '<div class="report-loading">Loading report…</div>';
  try {
    const query = new URLSearchParams(Object.entries(state).filter(([, value]) => value));
    const response = await fetch(`${apiBase}/reports?${query}`);
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Reports are unavailable.');

    render(root, data);
  } catch (error) {
    root.innerHTML = `<div class="report-empty"><strong>Reports are unavailable.</strong><br>${escape(error.message)}</div>`;
  } finally {
    root.removeAttribute('aria-busy');
  }
}

export function renderReports(root) {
  return load(root);
}
