import { apiBase, preferences } from './scope.js';
import { clean, runExportButtons } from './exports.js';

const text = (value) => String(value ?? '');
const statusClass = (status) =>
  ['passed', 'failed', 'timedOut', 'interrupted', 'skipped'].includes(status) ? status : 'unknown';
const duration = (milliseconds) => {
  const value = Number(milliseconds || 0);
  return value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}s` : `${value}ms`;
};
const when = (value) => (value ? new Date(value).toLocaleString() : 'Unknown time');
const titleFor = (item) => item.title || item.test_key || 'Unnamed check';

function element(name, className, content) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function badge(status) {
  return element('span', `run-state ${statusClass(status)}`, text(status || 'unknown').replaceAll('_', ' '));
}

function statusOf(test) {
  if (test.outcome === 'expected_failure') return 'passed';
  if (test.outcome === 'unexpected_pass') return 'failed';
  return test.status || test.attempts?.at(-1)?.status || 'unknown';
}

function keyFor(test) {
  return `${test.project || ''}\u0000${test.file || ''}\u0000${test.case_id || test.test_key || test.title || ''}`;
}

function changeFor(test, baseline) {
  if (!baseline) return { kind: 'no-baseline', label: 'No baseline' };
  const prior = baseline.get(keyFor(test));
  if (!prior) return { kind: 'new', label: 'New check' };
  const now = statusOf(test);
  const then = statusOf(prior);
  if (now === 'skipped' || then === 'skipped')
    return { kind: 'skipped', label: 'Skipped in one or both runs' };
  if (then !== 'passed' && now === 'passed') return { kind: 'fixed', label: 'Fixed since prior run' };
  if (then === 'passed' && now !== 'passed') return { kind: 'regressed', label: 'Regression' };
  if (now !== 'passed') return { kind: 'persistent', label: 'Still failing' };
  return { kind: 'stable', label: 'Still passing' };
}

function metric(label, value, note) {
  const card = element('article', 'run-metric');
  card.append(element('small', '', label), element('strong', '', value));
  if (note) card.append(element('span', '', note));
  return card;
}

function artifactLink(artifact) {
  if (!artifact?.path) return null;
  if (!/^\/api\/evidence\/[a-f0-9-]{36}\.png$/i.test(artifact.path))
    return element('code', 'run-muted', artifact.name + ' · ' + artifact.path);
  const link = element('a', 'run-evidence', artifact.name || 'View evidence');
  link.href = apiBase+artifact.path.slice(4);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function attemptRail(attempts = []) {
  const rail = element('ol', 'attempt-rail');
  if (!attempts.length) {
    rail.append(element('li', 'empty-attempt', 'No retry detail was retained for this check.'));
    return rail;
  }
  attempts.forEach((attempt, index) => {
    const row = element('li', `attempt ${statusClass(attempt.status)}`);
    row.append(
      element('span', 'attempt-index', `Attempt ${index + 1}`),
      badge(attempt.status),
      element('time', '', duration(attempt.duration_ms)),
    );
    if (attempt.error_message) {
      const error = element('span', 'attempt-error', clean(attempt.error_message));
      error.title = clean(attempt.error_message);
      row.append(error);
    }
    rail.append(row);
  });
  return rail;
}

function stepList(steps = []) {
  if (!steps.length) return null;
  const section = element('section', 'step-list');
  section.append(element('strong', '', 'Scenario steps'));
  const list = element('ol', '');
  for (const step of steps) {
    const item = element('li', `step ${statusClass(step.status)}`);
    item.append(
      element(
        'span',
        'step-name',
        (step.step || step.name || 'Unnamed step') +
          (step.healed ? ' · Auto-healed by stable ID' + (step.replacement ? ' → ' + step.replacement : '') : '') +
          (step.decision ? ' · ' + step.decision.choice + ' (' + step.decision.policy + ')' : ''),
      ),
      badge(step.status === 'notRun' ? 'not run' : step.status),
      element('time', '', step.status === 'notRun' ? '—' : duration(step.durationMs ?? step.duration_ms)),
    );
    list.append(item);
  }
  section.append(list);
  return section;
}

function overview(root, data, visible) {
  const { run, baseline } = data;
  const passed = visible.filter((test) => statusOf(test) === 'passed').length;
  const failed = visible.filter((test) => !['passed', 'skipped'].includes(statusOf(test))).length;
  const flaky = visible.filter((test) => test.flaky).length;
  const skipped = visible.filter((test) => test.status === 'skipped').length;
  const changes = visible.map((test) => changeFor(test, baseline?.tests));
  const regressions = changes.filter((change) => change.kind === 'regressed').length;
  const fixed = changes.filter((change) => change.kind === 'fixed').length;
  const band = element('section', 'run-overview');
  const heading = element('div', 'run-overview-heading');
  heading.append(element('b', '', 'RUN REPORT'), element('h1', '', run.project || 'QA run'));
  heading.append(element('p', '', `${when(run.started_at)} · ${duration(run.duration_ms)} total`));
  if (run.metadata?.interrupted)
    heading.append(element('p', '', 'Round interrupted. Counts cover only the checks that ran.'));
  const provenance = [
    run.metadata?.environment,
    run.metadata?.build,
    run.metadata?.commit,
    run.metadata?.planId?.startsWith('library-') && run.metadata.planId,
    run.metadata?.planVersion,
  ]
    .filter(Boolean)
    .join(' · ');
  if (provenance) heading.append(element('p', 'run-provenance', provenance));
  band.append(heading);
  const metrics = element('div', 'run-metrics');
  metrics.append(
    metric(
      'Passed',
      passed + failed ? `${passed}/${passed + failed}` : 'No score',
      `${failed} failed · ${skipped} skipped`,
    ),
    metric(
      'Change since prior',
      baseline ? `${regressions} regressed` : 'No baseline',
      baseline ? `${fixed} fixed` : 'Run this suite again to compare',
    ),
    metric(
      'Stability',
      flaky ? `${flaky} flaky` : 'No flakes',
      flaky ? 'Passed after a failed attempt' : 'No passes needed recovery',
    ),
  );
  band.append(metrics);
  root.append(band);
}

function comparison(root, tests, baseline) {
  const section = element('section', 'run-comparison');
  section.append(element('h2', '', 'Changes since the previous run'));
  if (!baseline) {
    section.append(
      element(
        'p',
        'run-muted',
        'This is the first comparable run. QA Buddy will identify fixed, persistent and regressed checks after another run of this scope.',
      ),
    );
    root.append(section);
    return;
  }
  const previous = element('a', 'run-back', 'Inspect baseline · ' + when(baseline.run.started_at));
  previous.href = '#result/' + encodeURIComponent(baseline.run.id);
  section.append(previous);
  const prior = baseline.tests || new Map();
  const groups = [
    ['regressed', 'Regressed'],
    ['fixed', 'Fixed'],
    ['persistent', 'Persistent failures'],
    ['new', 'New checks'],
  ];
  const grid = element('div', 'comparison-grid');
  for (const [kind, label] of groups) {
    const matching = tests.filter((test) => changeFor(test, prior).kind === kind);
    const card = element('article', `comparison-card ${kind}`);
    card.append(element('small', '', label), element('strong', '', String(matching.length)));
    if (matching.length) {
      const list = element('ul', '');
      matching.slice(0, 3).forEach((test) => list.append(element('li', '', titleFor(test))));
      if (matching.length > 3) list.append(element('li', '', `+${matching.length - 3} more`));
      card.append(list);
    } else card.append(element('span', '', 'None'));
    grid.append(card);
  }
  section.append(grid);
  root.append(section);
}

function filterControls(root, tests, rerender) {
  const controls = element('section', 'run-filter card');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search checks, role, lane or error';
  search.setAttribute('aria-label', 'Search checks');
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Filter checks by result');
  [
    ['all', 'All results'],
    ['failed', 'Needs attention'],
    ['passed', 'Passed'],
    ['skipped', 'Skipped'],
    ['flaky', 'Flaky'],
    ['retried', 'Retried'],
  ].forEach(([value, label]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.append(option);
  });
  const update = () => {
    const phrase = search.value.trim().toLowerCase();
    const filtered = tests.filter((test) => {
      const status = statusOf(test);
      const matchingStatus =
        select.value === 'all' ||
        (select.value === 'failed' && !['passed', 'skipped'].includes(status)) ||
        (select.value === 'passed' && status === 'passed') ||
        (select.value === 'skipped' && status === 'skipped') ||
        (select.value === 'flaky' && test.flaky) ||
        (select.value === 'retried' && Number(test.retries || 0) > 0);
      return matchingStatus && (!phrase || JSON.stringify(test).toLowerCase().includes(phrase));
    });
    rerender(filtered);
  };
  search.addEventListener('input', update);
  select.addEventListener('change', update);
  controls.append(element('strong', '', 'Inspect checks'), search, select);
  root.append(controls);
}

function checks(root, data, visible) {
  const { tests, artifacts, attempts, baseline } = data;
  const section = root.querySelector('.run-checks') || element('section', 'run-checks');
  section.replaceChildren();
  section.append(element('h2', '', `Checks · ${visible.length} shown`));
  const list = element('div', 'run-check-list');
  for (const test of visible) {
    const status = statusOf(test);
    const details = document.createElement('details');
    details.open = !['passed', 'skipped'].includes(status) && list.childElementCount < 3;
    details.className = `run-check ${statusClass(status)}`;
    const summary = document.createElement('summary');
    const title = element('span', 'run-check-title', titleFor(test));
    const meta = element('span', 'run-check-meta');
    meta.append(
      badge(['unexpected_pass', 'expected_failure'].includes(test.outcome) ? test.outcome : status),
      element('small', '', `${test.project || 'Default lane'} · ${duration(test.duration_ms)}`),
    );
    summary.append(title, meta);
    details.append(summary);
    const body = element('div', 'run-check-body');
    const change = changeFor(test, baseline?.tests);
    body.append(element('span', `run-change ${change.kind}`, change.label));
    if (test.quality && Object.keys(test.quality).length) {
      const quality = element(
        'p',
        'run-muted',
        Object.entries(test.quality)
          .filter(([, v]) => v != null)
          .map(([key, value]) => {
            if (key === 'performance' && typeof value === 'object')
              return (
                'Page load ' + duration(value.loadMs) + ' · DOM ready ' + duration(value.domContentLoadedMs)
              );
            if (key === 'accessibility' && Array.isArray(value))
              return value.length ? 'Accessibility findings · ' + value.join(' ') : '';
            if (key === 'visual' && value.state)
              return (
                'Visual · ' +
                value.state.replaceAll('-', ' ') +
                (value.difference != null ? ' · ' + value.difference + '% changed' : '')
              );
            return key + ' · ' + (typeof value === 'object' ? JSON.stringify(value) : value);
          })
          .filter(Boolean)
          .join(' · '),
      );
      if (quality.textContent) body.append(quality);
    }
    if (test.location) body.append(element('p', 'run-muted', test.location));
    if (test.error_message) {
      const error = element('pre', 'run-error', clean(test.error_message));
      body.append(error);
    }
    const testAttempts =
      test.attempts ||
      attempts?.filter((attempt) =>
        attempt.test_id != null ? attempt.test_id === test.id : attempt.test_key === test.test_key,
      ) ||
      [];
    body.append(attemptRail(testAttempts));
    const steps = stepList(test.steps);
    if (steps) body.append(steps);
    const testArtifacts = (artifacts || []).filter((artifact) =>
      artifact.test_id != null ? artifact.test_id === test.id : artifact.test_key === test.test_key,
    );
    const links = testArtifacts.map(artifactLink).filter(Boolean);
    if (links.length) {
      const evidence = element('div', 'run-evidence-group');
      evidence.append(element('strong', '', 'Evidence'), ...links);
      body.append(evidence);
    }
    details.append(body);
    list.append(details);
  }
  if (!visible.length) list.append(element('div', 'run-empty', 'No checks match this view.'));
  section.append(list);
  if (!section.isConnected) root.append(section);
}

export function renderRun(root, data, parent) {
  root.replaceChildren();
  const raw = data;
  if (data.baseline)
    data = {
      ...data,
      baseline: { ...data.baseline, tests: new Map(data.baseline.tests.map((t) => [keyFor(t), t])) },
    };
  const { run, tests = [], campaign } = data;
  const fromReports = parent === 'reports';
  const back = element(
    'a',
    'run-back',
    fromReports ? '← Back to reports' : parent ? '← Back to campaign' : '← Run history',
  );
  back.href = fromReports ? '#reports' : parent ? `#detail/${encodeURIComponent(parent)}` : '#runs';
  root.append(back);
  overview(root, data, tests);
  if (campaign) {
    const context = element('aside', 'run-context');
    context.append(
      element('strong', '', `Campaign round ${campaign.round || '—'}`),
      element('span', '', campaign.target || 'Target unavailable'),
      element('span', '', campaign.delivery || campaign.output || 'JSON journal'),
    );
    const journal = element('a', '', 'Open campaign →');
    journal.href = '#detail/' + encodeURIComponent(campaign.id);
    context.append(journal);
    if (campaign.receipt) context.append(element('span', '', campaign.receipt));
    if (campaign.workItem?.url?.startsWith('https://dev.azure.com/')) {
      const issue = element('a', '', 'Open work item');
      issue.href = campaign.workItem.url;
      issue.rel = 'noopener noreferrer';
      issue.target = '_blank';
      context.append(issue);
    }
    root.append(context);
  }
  const exports = runExportButtons(raw);
  const print = element('button', 'light', 'Print / save PDF');
  print.onclick = () => window.print();
  exports.append(print);
  exports.append(element('small', 'run-muted', 'Downloads include all checks.'));
  if (exports) root.append(exports);
  const scope = 'qabuddy.pin.' + JSON.stringify(campaign ? [campaign.id] : [run.project, run.source]);
  const pin = element('button', 'light', 'Pin as baseline');
  let saved;
  try {
    saved = preferences.getItem(scope);
  } catch {}
  if (saved === run.id) pin.textContent = 'Unpin baseline';
  pin.onclick = () => {
    try {
      if (saved === run.id) preferences.removeItem(scope);
      else preferences.setItem(scope, run.id);
      renderRun(root, { ...raw, baseline: raw.autoBaseline ?? raw.baseline, pinned: false }, parent);
    } catch {
      pin.textContent = 'Storage unavailable';
    }
  };
  exports.append(pin);
  if (saved && saved !== run.id) {
    const compare = element(
      'button',
      'light',
      data.pinned ? 'Use automatic baseline' : 'Compare with pinned run',
    );
    compare.onclick = async () => {
      if (data.pinned) return renderRun(root, { ...raw, baseline: raw.autoBaseline, pinned: false }, parent);
      compare.disabled = true;
      try {
        const response = await fetch(
          apiBase+'/runs/' + encodeURIComponent(run.id) + '?baseline=' + encodeURIComponent(saved),
        );
        const detail = await response.json();
        if (!response.ok || !detail.baseline) throw Error('Choose an earlier run with matching checks.');
        if (compare.isConnected)
          renderRun(root, { ...detail, autoBaseline: raw.baseline, pinned: true }, parent);
      } catch (e) {
        compare.textContent = e.message;
        compare.disabled = false;
      }
    };
    exports.append(compare);
  }
  comparison(root, tests, data.baseline);
  if (data.pinned)
    root
      .querySelector('.comparison-grid')
      ?.parentElement.querySelector('h2')
      ?.replaceChildren('Changes since pinned baseline');
  filterControls(root, tests, (visible) => {
    checks(root, data, visible);
  });
  checks(
    root,
    data,
    [...tests].sort(
      (a, b) =>
        Number(['passed', 'skipped'].includes(statusOf(a))) -
        Number(['passed', 'skipped'].includes(statusOf(b))),
    ),
  );
}
