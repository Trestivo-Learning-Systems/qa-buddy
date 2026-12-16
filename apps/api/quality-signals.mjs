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
export function qualityLinks(signals, flows) {
  const byId = new Map();
  for (const s of signals) byId.set(s.source + ' ' + s.reference, s);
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
            latest: w.observations.at(-1)?.passed,
          };
        })
        .filter((w) => w.terms.length)
        .sort((a, b) => b.terms.length - a.terms.length)
        .slice(0, 5);
      const evidence = !candidates.length
        ? 'No matching workflow'
        : candidates.some((w) => w.latest === false)
          ? 'Review failure'
          : candidates.some((w) => w.latest === true)
            ? 'Passing candidate'
            : 'Unobserved candidate';
      const score = weights[s.source] + (evidence === 'Passing candidate' ? 0 : 35);
      return { ...s, candidates, evidence, score };
    })
    .sort((a, b) => b.score - a.score);
}
