export function requireValid(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export async function send(url, payload, headers = {}, method = 'POST', describeError) {
  const response = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  }).catch(() => {
    throw new Error('Connection failed. Check the configured service and timeout.');
  });
  if (!response.ok && describeError && [400, 422].includes(response.status)) {
    const details = await response.json().catch(() => null);
    const hint = describeError(details?.error);
    if (hint) requireValid(false, hint, 502);
  }
  requireValid(
    response.ok,
    `Service returned HTTP ${response.status}. Check credentials and configuration.`,
    502,
  );
  return response;
}
