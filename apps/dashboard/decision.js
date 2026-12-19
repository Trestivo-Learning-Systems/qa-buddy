const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const date = (v) => new Date(v).toLocaleString();
const label = (s) => (s ? String(s).replace(/^./, (c) => c.toUpperCase()) : '');
export function gateInputs(form) {
  const { environment, build, commit, maxSeconds, maxFailures } = form.elements;
  if (
    [environment, build, commit].some((f) => f.value.trim()) &&
    (!environment.value.trim() || !build.value.trim())
  ) {
    form.querySelector('#buildDetails').open = true;
    (!environment.value.trim() ? environment : build).focus();
    throw Error(
      'Supply both the environment and build, or leave release details empty for an unverified run.',
    );
  }
  return {
    environment: environment.value.trim(),
    build: build.value.trim(),
    commit: commit.value.trim(),
    gates: {
      maxDurationMs: maxSeconds.value ? Number(maxSeconds.value) * 1000 : null,
      maxFailures: Number(maxFailures.value || 0),
      requireVerifiedBuild: true,
    },
  };
}
export function showCoverage(root, preview) {
  const planned = preview.lanes.reduce((n, l) => n + l.planned, 0);
  root.innerHTML = `<div class="lane-title"><b>PLANNED COVERAGE</b><strong>${planned} check${planned === 1 ? '' : 's'}</strong></div>
 <div class="lane-grid">${preview.lanes.map((l) => `<div class="lane-row ${l.planned ? '' : 'missing'}"><span>${esc(l.profile || 'Guest')} · ${esc(label(l.lane))}</span><strong>${l.planned || 'Missing'}</strong></div>`).join('')}</div>`;
}
export function deployment(item) {
  const r = item.release;
  return r?.verified
    ? {
        round: item.round,
        previousBuild: r.build,
        environment: r.environment,
        ...(r.commit ? { previousCommit: r.commit, commit: 'NEW-COMMIT' } : {}),
        build: 'NEW-BUILD',
      }
    : { round: item.round };
}
export function retestFields(item) {
  if (!item.release?.verified) return '';
  return `<div class="beta-fields"><label>New build<input id="newBuild" maxlength="160" placeholder="After ${esc(item.release.build)}" required></label><label>New commit${item.release.commit ? '' : ' (optional)'}<input id="newCommit" maxlength="160" ${item.release.commit ? 'required' : ''}></label></div>`;
}
export function actionPayload(item, button) {
  const action = button.dataset.action;
  const payload = { round: item.round, profile: button.dataset.profile };
  if (action === 'reconcile') payload.confirmedAbsent = true;
  if (action === 'retest' && item.release?.verified) {
    const build = document.querySelector('#newBuild').value.trim(),
      commit = document.querySelector('#newCommit').value.trim();
    if (!build || (item.release.commit && !commit))
      throw Error('Enter the new deployment details before retesting.');
    return { ...deployment(item), build, commit };
  }
  if (action === 'exception') {
    payload.runId = item.results.at(-1)?.runId;
    const scope = button.closest('details');
    for (const input of scope.querySelectorAll('input,textarea')) {
      if (!input.reportValidity()) throw Error('Complete the exception record.');
      payload[input.name] =
        input.name === 'expiresAt' ? new Date(input.value).toISOString() : input.value.trim();
    }
  }
  return payload;
}
export function decision(item) {
  const release = item.release;
  if (!release) return '';
  const result = item.results.findLast((r) => r.round === item.round);
  const decision = result?.release;
  const status = decision?.underlying || decision?.state || 'incomplete';
  const note =
    decision?.reason ||
    {
      auth_required: 'Finish sign-in to collect the remaining evidence.',
      testing: 'Checks are running.',
      reporting: 'Results are being prepared.',
      stopped: 'This round was stopped.',
    }[item.status] ||
    'No completed evidence for this round.';
  const entries = release.exceptions || [];
  const title = { incomplete: 'Incomplete', blocked: 'Blocked', ready: 'Ready' }[status] || 'Review required';
  const coverage = decision?.coverage || [];
  const metadata = [
    release.environment,
    release.build && 'Build ' + release.build,
    release.commit && 'Commit ' + release.commit,
    release.planVersion && 'Plan ' + release.planVersion,
  ].filter(Boolean);
  return `<article class="gate-panel ${esc(status)}">
 <div class="row"><div><b>RELEASE DECISION · ROUND ${item.round}</b><h2>${title}</h2></div>
 <button class="light" data-certificate>Print release report</button></div>
 <p>${esc(note)}</p><small>${esc(metadata.join(' · ') || 'Local check · no build recorded')}</small>
 ${!release.verified && decision ? '<small>Build provenance missing. Test results still count toward history.</small>' : ''}
 ${coverage.length ? `<div class="lane-grid">${coverage.map((l) => `<div class="lane-row ${l.missing ? 'missing' : ''}"><span>${esc(l.identity)} · ${esc(label(l.lane))}</span><strong>${l.completed}/${l.planned} run</strong></div>`).join('')}</div>` : ''}
 ${decision?.gates ? `<small>Failure allowance ${decision.gates.maxFailures} · ${decision.gates.maxDurationMs ? 'Time limit ' + decision.gates.maxDurationMs / 1000 + 's' : 'No time limit'} · ${(decision.durationMs / 1000).toFixed(2)}s recorded</small>` : ''}
 ${entries.map((e) => `<div class="gate-entry"><strong>Exception · ${esc(e.approvedBy)} · round ${esc(e.round || '?')} · ${e.runId ? 'run ' + esc(e.runId) : 'Legacy record'}</strong><p>${esc(e.reason)}</p><small>${esc(date(e.recordedAt))} · ${e.expiresAt ? (Date.parse(e.expiresAt) <= Date.now() ? 'Expired ' : 'Expires ') + esc(date(e.expiresAt)) : 'No expiry'}</small></div>`).join('')}
 ${
   decision && status !== 'ready' && ['waiting', 'failed', 'exhausted', 'passed', 'auth_required'].includes(item.status)
     ? `<details class="no-print"><summary>Record an exception</summary><p>Record a local decision alongside the original result. This does not verify the approver’s identity or change failing tests.</p>
 <div class="beta-fields"><label>Approved by<input name="approvedBy" required minlength="2" maxlength="120" autocomplete="off"></label><label>Expires<input name="expiresAt" type="datetime-local" required></label></div>
 <label>Reason<textarea name="reason" minlength="8" maxlength="800" required></textarea></label>
 <button data-action="exception">Save exception</button></details>`
     : ''
 }</article>`;
}

// Diagnose only the recorded step. Never change an approved assertion or release state.
export function triage(item, result, failure, campaigns) {
  const same = (test) => test.project === failure.project && test.title === failure.title;
  const step = failure.steps?.find((s) => s.status === 'failed');
  const action = step?.step.split(' ')[0];
  const hint = action === 'outcome'
    ? /unavailable/i.test(failure.error?.message)
      ? 'Check adapter connectivity and permissions before retrying.'
      : 'Compare the downstream record with the expected outcome for this reference.'
    : ['status','api','json'].includes(action)
      ? 'Check the response status and payload against the approved API contract.'
      : ['fill','click','choose','available','upload'].includes(action)
        ? 'Inspect the control name, identity and enabled state. Review any replacement before reuse.'
        : 'Compare the expected result with the last completed step and captured evidence.';
  const prior = campaigns.filter(c => c.target === item.target && c.script === item.script &&
    c.fixture === item.fixture && c.mode === item.mode &&
    c.release?.environment === item.release?.environment &&
    JSON.stringify(c.profiles) === JSON.stringify(item.profiles) &&
    JSON.stringify(c.testOptions) === JSON.stringify(item.testOptions))
    .flatMap(c => c.results)
    .filter(r => Date.parse(r.startedAt) < Date.parse(result.startedAt) && r.tests?.some(same))
    .sort((a,b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const clean = prior.find(r => r.release?.underlying === 'ready' && r.release.provenance?.verified &&
    r.failed === 0 && r.skipped === 0);
  const repeat = prior.filter(r => r.failures?.some(same)).length;
  const fixture = result.fixtureReceipt || (item.fixtureReceipt?.round === result.round && item.fixtureReceipt);
  return [
    hint,
    step && 'Failed step ' + (failure.steps.indexOf(step) + 1) + ' · ' + action + ' · ' + step.durationMs + ' ms',
    'Previous failures for this check ' + repeat + ' of ' + prior.length + ' comparable rounds',
    clean ? 'Last clean build ' + clean.release.provenance.build : 'No earlier clean build in comparable history',
    item.fixture === 'managed' && (fixture?.cleaned ? 'Cleanup confirmed' : 'Cleanup evidence unavailable'),
    failure.steps?.some(s => s.healed) && 'A control was recovered during this check. Inspect the replacement.',
  ].filter(Boolean);
}

function roundOutcome(result) {
  if (result.failed) return 'failed';
  if (!result.passed || result.skipped || result.interrupted ||
      result.release?.coverage?.some(entry => entry.required !== false && entry.missing > 0))
    return 'incomplete';
  return 'passed';
}

export function roundSummary(result) {
  const counts = `Round ${result.round} · ${result.passed} passed · ${result.failed} failed`;
  return roundOutcome(result) === 'incomplete' ? counts + ' · Incomplete' : counts;
}

export function roundTrail(item) {
  const marks = item.results.map((result) => {
    const outcome = roundOutcome(result);
    const label = esc(roundSummary(result));
    const symbol = { failed: '×', incomplete: '…', passed: '✓' }[outcome];
    return `<span class="mark ${outcome}" role="img" aria-label="${label}" title="${label}">${symbol}</span>`;
  });
  if (item.results.length < item.round) {
    marks.push(
      `<span class="mark" role="img" aria-label="Round ${item.round}: ${esc(item.status)}">${item.status === 'error' ? '!' : '…'}</span>`,
    );
  }
  return `<span class="trail">${marks.join('')}<span>Round ${item.round} of ${item.limit}</span></span>`;
}
