import { createHash, randomUUID } from 'node:crypto';
import { requireValid } from './http.mjs';

const identifier = /^[A-Za-z0-9][A-Za-z0-9._/@:+-]{0,159}$/;

function optionalIdentifier(value, label) {
  if (value === undefined || value === null || value === '') return null;
  requireValid(typeof value === 'string' && identifier.test(value), `Use a short ${label} identifier.`);
  return value;
}

export function releaseSettings(input = {}) {
  const environment = optionalIdentifier(input.environment, 'environment');
  const build = optionalIdentifier(input.build, 'build');
  const commit = optionalIdentifier(input.commit, 'commit');
  const planVersion = optionalIdentifier(input.planVersion, 'plan version');
  const planId = optionalIdentifier(input.planId, 'plan ID');
  const baseline = optionalIdentifier(input.baseline, 'baseline');
  requireValid(
    Boolean(environment) === Boolean(build),
    'Supply both the environment and build, or leave release details empty.',
  );
  requireValid(!commit || Boolean(build), 'A commit requires a build and environment.');
  return {
    environment,
    build,
    commit,
    planId,
    planVersion,
    baseline,
    verified: Boolean(environment && build),
    gates: gateSettings(input.gates),
  };
}

export function gateSettings(input) {
  if (input === undefined) return { maxFailures: 0, requireVerifiedBuild: true, maxDurationMs: null };
  requireValid(
    input && typeof input === 'object' && !Array.isArray(input),
    'Release gates must be an object.',
  );
  const maxFailures = input.maxFailures ?? 0;
  const maxDurationMs = input.maxDurationMs ?? null;
  requireValid(
    Number.isInteger(maxFailures) && maxFailures >= 0 && maxFailures <= 1000,
    'Choose 0–1,000 allowed failures.',
  );
  requireValid(
    maxDurationMs === null ||
      (Number.isInteger(maxDurationMs) && maxDurationMs >= 1000 && maxDurationMs <= 86_400_000),
    'Duration gate must be 1 second to 24 hours.',
  );
  return { maxFailures, requireVerifiedBuild: true, maxDurationMs };
}

export function planFingerprint(item) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        script: item.script,
        mode: item.mode,
        profiles: item.profiles,
        target: item.target,
        testOptions: item.testOptions,
        fixture: item.fixture,
        knowledgeVersion: item.knowledge?.version,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

export function expectedCoverage(item, scenarios) {
  const lanes = item.mode === 'both' ? ['standard', 'adversarial'] : [item.mode];
  const identities = item.profiles?.length ? item.profiles : ['guest'];
  const rows = [];
  for (const lane of lanes) {
    for (const identity of identities) {
      const applicable = scenarios.filter(
        (scenario) =>
          (lane === 'adversarial' || !scenario.edge) && (!scenario.profile || scenario.profile === identity),
      );
      rows.push({ lane, identity, planned: applicable.length, required: applicable.length > 0 });
    }
  }
  return rows;
}

export function activeExceptions(item, runId) {
  return (item.release?.exceptions || []).filter(
    (entry) => runId && entry.runId === runId && entry.round === item.round &&
      (!entry.expiresAt || Date.parse(entry.expiresAt) > Date.now()),
  );
}

export function evaluateRelease(item, tests, scenarios, interruption, runId) {
  const outcome = (test) => test.status || test.attempts?.at(-1)?.status || 'interrupted';
  const reviewedExit = scenarios[0]?.steps?.[0]?.startsWith('verified-exit ');
  const coverage = expectedCoverage(item, scenarios).map((entry) => {
    const lane = entry.lane + (!item.profiles?.length ? '' : ' · ' + entry.identity);
    const observed = tests.filter((test) => test.project === lane);
    // A failed launch is an attempt, but cannot cover an unexecuted exit.
    const completed = observed.filter((test) => {
      if (outcome(test) === 'skipped') return false;
      if (!reviewedExit) return true;
      const event = test.steps?.[0];
      return event?.step?.startsWith('verified-exit ') &&
        (event.status === 'passed' || (event.status === 'failed' && event.exitAssertionRan === true));
    }).length;
    const skipped = observed.filter((test) => outcome(test) === 'skipped').length;
    return {
      ...entry,
      executed: observed.length,
      completed,
      skipped,
      missing: Math.max(0, entry.planned - completed),
    };
  });
  const gates = item.release?.gates || gateSettings();
  const failed = tests.filter((test) => ['failed', 'timedOut', 'interrupted'].includes(outcome(test))).length;
  const durationMs = tests.reduce(
    (total, test) =>
      total + Number(test.attempts?.reduce((sum, attempt) => sum + Number(attempt.durationMs || 0), 0) ?? 0),
    0,
  );
  const missing = coverage.filter((entry) => entry.required && entry.missing > 0);
  const paused = item.status === 'auth_required' || interruption?.authRequired;
  const exceptions = activeExceptions(item, runId);
  const blocked = failed > gates.maxFailures;
  const overDuration = gates.maxDurationMs !== null && durationMs > gates.maxDurationMs;
  const visualReview = tests.filter((test) => {
    const state = String(test.quality?.visual?.state || '').toLowerCase();
    return ['changed', 'needs-approval', 'not-captured'].includes(state);
  });
  const unlinked = (item.knowledge?.requirements || []).filter((r) => !r.checks?.length);
  const reasons = [
    blocked && `${failed} failed checks exceed the allowance of ${gates.maxFailures}`,
    missing.length && `${missing.length} required coverage gap(s)`,
    interruption?.unresolved && 'Protected session cleanup unverified. Resolve the session before starting a new campaign.',
    paused && 'Authentication is awaiting an operator',
    interruption && !paused && 'Execution interrupted before verification completed',
    unlinked.length && `${unlinked.length} unlinked requirements`,
    overDuration && `Duration ${durationMs} ms exceeds the limit of ${gates.maxDurationMs} ms`,
    visualReview.length && `${visualReview.length} visual checks need review`,
    !item.release?.verified && 'No build and environment recorded',
  ].filter(Boolean);
  const incomplete = reasons.length > 0;
  const reason =
    reasons.join(' · ') ||
    (failed ? 'Within the configured failure allowance' : 'All required evidence completed');
  const state = blocked ? 'blocked' : incomplete ? 'incomplete' : 'ready';
  return {
    state: !interruption?.unresolved && exceptions.length && state !== 'ready' ? 'exception' : state,
    underlying: state,
    reason,
    reasons,
    coverage,
    failed,
    durationMs,
    visualReview: visualReview.map((test) => ({
      title: test.title,
      project: test.project,
      quality: test.quality,
    })),
    gates,
    exceptions,
    evaluatedAt: new Date().toISOString(),
  };
}

export function validateDeployment(input, release) {
  requireValid(input && typeof input === 'object', 'Send a deployment receipt.');
  if (!release?.verified) return { verified: false, legacy: true, receivedAt: new Date().toISOString() };
  const build = optionalIdentifier(input.build, 'build');
  const previousBuild = optionalIdentifier(input.previousBuild, 'previous build');
  const commit = optionalIdentifier(input.commit, 'commit');
  const previousCommit = optionalIdentifier(input.previousCommit, 'previous commit');
  const environment = optionalIdentifier(input.environment, 'environment');
  requireValid(
    previousBuild === release.build,
    'Deployment receipt must name the tested build as previousBuild.',
    409,
  );
  requireValid(build && build !== release.build, 'Deployment build must be a new build.', 409);
  requireValid(
    !release.commit || previousCommit === release.commit,
    'Deployment receipt must name the tested commit as previousCommit.',
    409,
  );
  requireValid(
    !release.commit || (commit && commit !== release.commit),
    'Deployment commit must be a new commit.',
    409,
  );
  requireValid(
    !release.environment || environment === release.environment,
    'Deployment environment does not match this campaign.',
    409,
  );
  requireValid(
    !release.deployments?.some(
      (entry) =>
        (entry.build === build || entry.previousBuild === build) && entry.environment === environment,
    ),
    'This deployment build was already used for this campaign.',
    409,
  );
  return {
    verified: true,
    previousBuild,
    previousCommit,
    build,
    commit,
    environment,
    receivedAt: new Date().toISOString(),
  };
}

export function recordException(item, input) {
  const results = item.results.filter((result) => result.round === item.round);
  const runId = results.at(-1)?.runId;
  // Older clients only supplied the round. After a resume that is ambiguous.
  requireValid(
    runId && (input.runId === runId || (input.runId === undefined && results.length === 1)),
    'Review the latest result before recording an exception.',
    409,
  );
  requireValid(
    typeof input.reason === 'string' && input.reason.trim().length >= 8 && input.reason.length <= 800,
    'Explain the exception in 8–800 characters.',
  );
  requireValid(
    typeof input.approvedBy === 'string' &&
      input.approvedBy.trim().length >= 2 &&
      input.approvedBy.length <= 120,
    'Name the person approving this exception.',
  );
  if (input.expiresAt) {
    requireValid(Number.isFinite(Date.parse(input.expiresAt)), 'Use a valid exception expiry.');
    requireValid(Date.parse(input.expiresAt) > Date.now(), 'Exception expiry must be in the future.');
  }
  const exception = {
    runId,
    id: randomUUID(),
    reason: input.reason.trim(),
    approvedBy: input.approvedBy.trim(),
    expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
    recordedAt: new Date().toISOString(),
  };
  item.release ??= {};
  item.release.exceptions ??= [];
  item.release.exceptions.push({ ...exception, round: item.round });
  return exception;
}
