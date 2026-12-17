// Timing data is numeric and allowlisted. Never include model output or HTTP headers in a notice.
export function readTimings(data, metrics) {
  for (const [name, key] of [
    ['load', 'load_duration'],
    ['queue', 'queue_duration'],
    ['generation', 'eval_duration'],
    ['prompt', 'prompt_eval_duration'],
  ]) {
    if (Number.isSafeInteger(data?.[key]) && data[key] >= 0) metrics[name] = Math.round(data[key] / 1e6);
  }
}

// Bound connection/first token, inactivity and total time separately. SSE heartbeats
// and empty deltas are not progress. Only deep local streams get the extra budget.
export function generationBudget(firstMs, idleMs, totalMs) {
  const controller = new AbortController();
  const expire = (phase) => controller.abort(new DOMException(phase, 'TimeoutError'));
  const hard = setTimeout(expire, totalMs, 'total');
  let timer = setTimeout(expire, firstMs, 'first token');
  return {
    signal: controller.signal,
    progress() {
      clearTimeout(timer);
      timer = setTimeout(expire, idleMs, 'idle');
    },
    close() {
      clearTimeout(timer);
      clearTimeout(hard);
    },
  };
}

export async function readVisionStream(response, metrics, start, budget) {
  let buffer = '',
    content = '',
    finish,
    done = false,
    size = 0;
  const elapsed = () => Math.round(performance.now() - start);
  function frame(line) {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') {
      done = true;
      return;
    }
    const data = JSON.parse(payload);
    if (data.error) throw Error();
    readTimings(data, metrics);
    const choice = data.choices?.[0];
    const delta = choice?.delta;
    if (
      [delta?.content, delta?.reasoning, delta?.reasoning_content].some(
        (s) => typeof s === 'string' && s.length,
      )
    ) {
      const now = elapsed();
      metrics.firstToken ??= now;
      metrics.maxGap = Math.max(metrics.maxGap ?? 0, now - (metrics.lastDelta ?? now));
      metrics.lastDelta = now;
      metrics.deltas = (metrics.deltas ?? 0) + 1;
      budget?.progress();
    }
    if (typeof delta?.content === 'string') content += delta.content;
    if (choice?.finish_reason) finish = choice.finish_reason;
  }
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    size += chunk.length;
    if (size > 8_000_000) throw Error();
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) frame(line);
    if (done) break;
  }
  if (!done && buffer) frame(buffer);
  if (metrics.firstToken != null) metrics.afterFirstToken = elapsed() - metrics.firstToken;
  metrics.tokenLimit = done && finish === 'length';
  // A disconnected stream must never turn a partial suggestion into an action.
  return {
    choices: [{ finish_reason: done && finish === 'stop' ? 'stop' : 'length', message: { content } }],
  };
}
