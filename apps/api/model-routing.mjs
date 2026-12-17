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

export function routeScreens(models, interpret, notices) {
  check(models.length, 'No eligible vision model. Check project research mode.');
  return async (input) => {
    let reason = 'initial',
      answer;
    for (const [i, model] of models.entries()) {
      if (i && !model.on.includes(reason)) continue;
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
        if (answer) answer = { ...answer, selector: null, action: 'stop', evidence: '' };
        reason = 'unavailable';
        continue;
      }
      notices.push(note + timing());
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
