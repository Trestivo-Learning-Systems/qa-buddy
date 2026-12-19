import { randomUUID } from 'node:crypto';
import { requireValid } from './http.mjs';

export const outbound = 'outbound:';
export const supportsOutbound = Boolean(process.env.QA_WORKER_SECRET && process.send);
const waiting = new Map();
if (supportsOutbound) process.on('message', (message) => waiting.get(message.relay)?.(message));

export function relay(op, fields) {
  requireValid(supportsOutbound && process.connected, 'Use a team server for outbound runners.', 409);
  return new Promise((resolve, reject) => {
    const relay = randomUUID();
    const finish = ({ status, result, error }) => {
      if (!waiting.delete(relay)) return;
      clearTimeout(timer);
      if (error) reject(Object.assign(Error(error), { status, retryable: status === 425 }));
      else resolve(result);
    };
    const fail = () => finish({ status: 503, error: 'Team runner service unavailable.' });
    const timer = setTimeout(fail, (fields.timeout || 12000) + 2000);
    waiting.set(relay, finish);
    process.send({ relay, request: { op, ...fields } }, (error) => {
      if (error) fail();
    });
  });
}

export async function runnerRequest(app, token, command, timeout = 12000, signal) {
  if (app.endpoint === outbound) {
    const { data, status } = await relay('request', { token, command, timeout });
    return Response.json(data, { status });
  }
  const url = new URL(app.endpoint);
  requireValid(
    url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      url.port &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'Use a loopback tunnel endpoint.',
  );
  return fetch(new URL(command.path, url), {
    method: 'POST',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
      'x-qa-app-id': app.id,
    },
    body: JSON.stringify(command.input),
  });
}
