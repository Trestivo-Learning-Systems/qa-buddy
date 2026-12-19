import { requireValid } from '../api/http.mjs';

import { exitSpec, validStep, syntax } from './step-syntax.mjs';
export { assertion, validStep, syntax } from './step-syntax.mjs';

export function checkStep(step, app) {
  requireValid(validStep(step, app), 'Unsupported step or unknown template for this target. ' + syntax);
}

// IncomingMessage closes when the body is consumed. The response stays live
// until the client disconnects or we finish returning the step result.
async function connected(response, run) {
  requireValid(response, 'Reviewed exit requires a connected direct runner.', 409);
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  response.once('close', disconnect);
  try {
    if (response.destroyed) disconnect();
    controller.signal.throwIfAborted();
    return await run(controller.signal);
  } finally {
    response.off('close', disconnect);
  }
}

export function openRunnerExit(response, open, publish) {
  return connected(response, async signal => {
    const session = await open(signal);
    // Authentication can finish concurrently with a disconnect. Keep the
    // runner busy until the helper releases the protected session.
    if (signal.aborted || response.destroyed) {
      await session.close();
      requireValid(false, 'Runner disconnected during sign-in.', 409);
    }
    return publish(session);
  });
}

export async function runRunnerStep(session, step, response) {
  if (!exitSpec(step)) return session.step(step);
  return connected(response, signal => session.step(step, { signal }));
}
