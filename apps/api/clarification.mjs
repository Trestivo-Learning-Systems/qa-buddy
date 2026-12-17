import { randomUUID } from 'node:crypto';
import { requireValid } from './http.mjs';

// Only the question ID and display labels cross the API boundary. Recompute candidates on every answer.
export function question(plan, stamp, options = []) {
  const id = randomUUID();
  plan.question = { id, stamp, selectors: options.map((c) => c.selector), expires: Date.now() + 300000 };
  return {
    id,
    options: options.map((c) =>
      c.key
        ? c.name + ' · ' + c.key + ' → ' + c.expected
        : c.name === c.selector
          ? c.name
          : c.name + ' · ' + c.selector,
    ),
    ...(options.some((c) => c.key) ? { keys: options.map((c) => c.key || null) } : {}),
  };
}

export function resolveQuestion(plan, stamp, choices, reply) {
  const pending = plan?.question;
  if (!pending && reply == null) return {};
  requireValid(
    pending && reply?.id === pending.id && Date.now() < pending.expires,
    'This question expired. Start a new attempt.',
    409,
  );
  delete plan.question;
  if (stamp !== pending.stamp) return { changed: true };
  if (reply.choice != null) {
    requireValid(
      Number.isInteger(reply.choice) &&
        pending.selectors[reply.choice] &&
        choices[reply.choice]?.selector === pending.selectors[reply.choice],
      'Choose a verified navigation option.',
    );
    return { selected: choices[reply.choice] };
  }
  requireValid(
    typeof reply.hint === 'string' && reply.hint.length <= 400 && !/[\x00-\x1f]/.test(reply.hint),
    'Use a single line of up to 400 characters.',
  );
  return { hint: reply.hint.trim() };
}
