import { requireValid as check } from './http.mjs';
const reasons = ['uncertain', 'exception', 'changed', 'unavailable'];
export function visionModels(env = process.env) {
  const list = [];
  if (env.PACK_VISION_MODEL)
    list.push({
      model: env.PACK_VISION_MODEL,
      url:
        env.PACK_VISION_URL || 'http://127.0.0.1:' + (env.PACK_VISION_PORT || 11434) + '/v1/chat/completions',
      keyEnv: 'PACK_VISION_KEY',
    });
  if (env.PACK_VISION_ROUTES) {
    let extra;
    try {
      extra = JSON.parse(env.PACK_VISION_ROUTES);
    } catch {}
    check(Array.isArray(extra), 'Use a JSON array for PACK_VISION_ROUTES.');
    list.push(...extra);
  }
  check(list.length <= 5, 'Configure at most five vision models.');
  return list.map((r) => {
    let url;
    try {
      url = new URL(r?.url);
    } catch {}
    const local = url && ['127.0.0.1', '[::1]'].includes(url.hostname);
    check(
      url &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.protocol === 'https:' || (local && url.protocol === 'http:')),
      'Use a loopback or HTTPS vision endpoint.',
    );
    check(
      typeof r.model === 'string' &&
        /^[a-zA-Z0-9._:/-]{1,150}$/.test(r.model) &&
        (!r.keyEnv || /^PACK_VISION_KEY(_[A-Z0-9_]+)?$/.test(r.keyEnv)),
      'Check vision model and key variable names.',
    );
    const api = r.api ?? (url.pathname.endsWith('/responses') ? 'responses' : 'chat');
    const on = r.on ?? reasons;
    check(
      ['chat', 'responses'].includes(api) &&
        (!r.effort || ['low', 'medium', 'high', 'xhigh', 'max'].includes(r.effort)) &&
        Array.isArray(on) &&
        on.every((x) => reasons.includes(x)),
      'Check API, reasoning effort and escalation triggers.',
    );
    return {
      model: r.model,
      url,
      api,
      effort: r.effort,
      local,
      on,
      key: r.keyEnv ? env[r.keyEnv] : undefined,
    };
  });
}

export function eligibleModels(models, settings) {
  const eligible = models.filter((m) => settings.mode !== 'offline' || m.local);
  return settings.escalate ? eligible : eligible.slice(0, 1);
}

export class VisionFailure extends Error {
  constructor(category) {
    super('No usable vision response (' + category + ').');
    this.category = category;
  }
}

// A broken second opinion is not permission to reuse an earlier suggestion.
// Ask the original local model one narrower question, without forwarding any
// model output. Only search menus on the already opened path can be proposed.
async function reconsiderSearch(input, primary, interpret, notices, cause) {
  const controls = input.controls.filter(
    (c) =>
      c.controlType === 'MenuShortcut' &&
      c.enabled === true &&
      c.role === 'button' &&
      /^F(?:[1-9]|1[0-2]) (Search|Find|Browse)\b/i.test(c.name) &&
      /^@id:item[A-Z][A-Za-z0-9_]{1,70}$/.test(c.selector) &&
      c.selector === '@id:' + c.automationId &&
      input.controls.filter((other) => other.selector === c.selector).length === 1,
  );
  if (!controls.length || controls.length > 12) return;
  const keys = controls.map((c) => c.name.split(' ')[0].toUpperCase());
  if (new Set(keys).size !== controls.length) return;
  const prefix = 'Vision · local search review · ' + cause;
  try {
    const next = await interpret({ ...input, controls, searchReview: true }, undefined, primary);
    if (
      next.selector &&
      !next.evidence &&
      !next.research &&
      !next.defect &&
      controls.some((c) => c.selector === next.selector)
    ) {
      notices.push(prefix + ' · proposed navigation');
      return next;
    }
  } catch {
    // Failed or malformed recovery must never dispatch an action.
  }
  notices.push(prefix + ' · stopped');
  return { answer: 'Search review stopped. Check the current menu.', selector: null, reviewStopped: true };
}

export function routeScreens(models, interpret, notices) {
  check(models.length, 'No eligible vision model. Check project research mode.');
  return async (input) => {
    let reason = 'initial',
      answer;
    for (const [i, model] of models.entries()) {
      if (i && !model.on.includes(reason)) continue;
      const canReconsider =
        i === models.length - 1 &&
        reason === 'uncertain' &&
        i === 1 &&
        model.local &&
        models[0].local &&
        answer &&
        !answer.defect &&
        !answer.research &&
        !answer.selector &&
        !answer.evidence &&
        !input.task &&
        !input.changed &&
        !input.researched &&
        input.route?.surface === 'windows' &&
        input.route.reviewOnly === false &&
        input.route.path?.length > 0 &&
        !input.route.shortcuts?.length;
      const label = model.model + (model.effort ? ' (' + model.effort + ')' : '');
      const note = 'Vision · ' + label + ' · ' + reason;
      const start = performance.now();
      let next, status;
      const metrics = {};
      const timing = () =>
        ' · ' +
        Math.round(performance.now() - start) +
        ' ms' +
        (Number.isInteger(status) ? ' · HTTP ' + status : '') +
        ['load', 'queue', 'prompt', 'firstToken', 'generation', 'afterFirstToken', 'lastDelta', 'maxGap']
          .filter((k) => Number.isSafeInteger(metrics[k]) && metrics[k] >= 0)
          .map((k) => ' · ' + k + ' ' + metrics[k] + ' ms')
          .join('') +
        (Number.isSafeInteger(metrics.deltas) ? ' · deltas ' + metrics.deltas : '');
      try {
        next = await interpret(
          input,
          undefined,
          model,
          (code) => {
            status = code;
          },
          metrics,
        );
      } catch (error) {
        const category = error instanceof VisionFailure ? error.category : 'unavailable';
        notices.push(note + timing() + ' · ' + category);
        if (canReconsider && metrics.tokenLimit === true && category === 'incomplete model output') {
          const retry = await reconsiderSearch(input, models[0], interpret, notices, category);
          if (retry) return retry;
        }
        if (answer) answer = { ...answer, selector: null, action: 'stop', evidence: '' };
        reason = 'unavailable';
        continue;
      }
      notices.push(note + timing());
      if (canReconsider && next.selector && next.evidence && !next.defect && !next.research) {
        const retry = await reconsiderSearch(input, models[0], interpret, notices, 'conflicting review');
        if (retry) return retry;
        return { answer: 'Conflicting review. Inspect the current menu.', selector: null };
      }
      // The agent has already checked this field locally. A second model cannot override that check.
      if (!answer?.defect && !next.defect && next.action === 'fill' &&
          input.task?.controlsOnly && input.task.retained?.includes(next.field)) {
        notices.push('Vision · previously verified field · review required');
        return { action: 'stop', selector: null, reviewStopped: true,
          answer: 'This field was already verified locally. Review the next step.' };
      }
      // A second opinion can explain an observed exception, never clear it or act on it.
      if (answer?.defect) {
        if (next.defect === answer.defect && !next.selector)
          answer = { ...next, defectOcr: answer.defectOcr, action: 'stop', selector: null };
      } else answer = next;
      if (answer.defect) {
        answer = { ...answer, action: 'stop', selector: null };
        reason = 'exception';
      } else if (
        answer.research?.trim() ||
        (!answer.selector && !answer.evidence && answer.action !== 'verify')
      )
        reason = 'uncertain';
      else if (!i && input.changed) reason = 'changed';
      else break;
    }
    if (!answer)
      throw Object.assign(Error('No usable response from eligible vision models.'), {
        visionUnavailable: true,
      });
    return answer;
  };
}
