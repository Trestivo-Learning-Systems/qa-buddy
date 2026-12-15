import { createHash } from 'node:crypto';

const failed = new Set(['failed', 'timedOut', 'interrupted']);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}

export const outcomeFor = (status, expectedStatus = 'passed') => {
  if (status === 'skipped') return 'skipped';
  if (status === 'timedOut' || status === 'interrupted') return 'unexpected_failure';
  const isFailure = failed.has(status);
  const expectedFailure = expectedStatus === 'failed';
  if (isFailure && expectedFailure) return 'expected_failure';
  if (!isFailure && expectedFailure) return 'unexpected_pass';
  return isFailure ? 'unexpected_failure' : 'passed';
};

export function runFingerprint({ project, startedAt, durationMs, source, metadata, rows }) {
  const stable = {
    project,
    startedAt,
    durationMs,
    source,
    metadata,
    rows: rows.map(({ artifacts, errorStack, ...row }) => row),
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(stable)))
    .digest('hex');
}
