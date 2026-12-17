import { requireValid } from './http.mjs';

const weights = { defect: 100, change: 80, requirement: 60 };
export function qualitySignal({ source, reference, note }) {
  requireValid(
    Object.hasOwn(weights, source) &&
      typeof source === 'string' &&
      typeof reference === 'string' &&
      reference.trim() &&
      reference.length <= 120 &&
      typeof note === 'string' &&
      note.trim() &&
      note.length <= 800,
    'Include a source, reference and description.',
  );
  return { source, reference: reference.trim(), note: note.trim() };
}
const tokens = (s) => [
  ...new Set(
    s
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !/^(the|and|for|see|click|available|test|with|must|should|from|this|that|when|into|app|src)$/.test(
            w,
          ),
      ),
  ),
];
function freshness(observation, now) {
  if (observation?.passed === false) return 'Failed';
  const age = now - new Date(observation?.at).getTime();
  if (observation?.passed !== true || !observation.at || !Number.isFinite(age) || age < 0)
    return 'No execution evidence';
  return age > 30 * 86400000 ? 'Stale' : 'Current pass';
}

export function qualityLinks(signals, flows, confirmations = []) {
  const byId = new Map();
  const now = Date.now();
  for (const s of signals) byId.set(s.source + ' ' + s.reference, s);
  const approved = new Set(
    confirmations.map((item) => [item.source, item.reference, item.flow].join('\0')),
  );
  return [...byId.values()]
    .map((s) => {
      const words = tokens(s.note);
      const candidates = flows
        .map((w) => {
          const fields = tokens([w.name, ...w.steps].join(' '));
          return {
            id: w.flow,
            name: w.name,
            terms: words.filter((t) => fields.includes(t)),
            state: freshness(w.observations.at(-1), now),
            latest: w.observations.at(-1)?.passed,
            confirmed: approved.has([s.source, s.reference, w.flow].join('\0')),
          };
        })
        .filter((w) => w.terms.length || w.confirmed)
        .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.terms.length - a.terms.length);
      const confirmed = candidates.filter((w) => w.confirmed);
      const evidence = !candidates.length
        ? 'No matching workflow'
        : !confirmed.length
          ? 'Needs owner confirmation'
        : confirmed.some((w) => w.latest === false)
          ? 'Confirmed failure'
          : confirmed.some((w) => w.state === 'Stale')
            ? 'Stale evidence'
          : confirmed.every((w) => w.state === 'Current pass')
            ? 'Confirmed passing check'
            : 'Confirmed but unobserved';
      const suggestions = candidates.filter(w => !w.confirmed);
      const suggestedEvidence = !suggestions.length
        ? 'No matching workflow'
        : suggestions.some((w) => w.latest === false)
          ? 'Review failure'
          : suggestions.some((w) => w.latest === true)
            ? 'Passing candidate'
            : 'Unobserved candidate';
      const score = weights[s.source] + (evidence === 'Confirmed passing check' ? 0 : 35);
      return { ...s, candidates: [...confirmed, ...suggestions.slice(0, 5)], evidence, suggestedEvidence: suggestions.length ? suggestedEvidence : evidence, score };
    })
    .sort((a, b) => b.score - a.score);
}

/** A deliberately conservative view. A flow is only covered after an owner links it. */
export function qualityCoverage(signals, flows, confirmations = [], now = Date.now()) {
  const links = new Set(confirmations.map((item) => item.flow));
  return flows.map((flow) => {
    const latest = flow.observations.at(-1);
    const state = links.has(flow.flow) ? freshness(latest, now) : 'Unlinked risk';
    return { flow: flow.flow, name: flow.name, project: flow.project, state, latest: latest?.at || null };
  });
}
