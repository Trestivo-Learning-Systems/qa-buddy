export function requireValid(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export async function send(url, payload, headers = {}, method = 'POST') {
  const response = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  }).catch(() => {
    throw new Error('Connection failed. Check the configured service and timeout.');
  });
  requireValid(
    response.ok,
    `Service returned HTTP ${response.status}. Check credentials and configuration.`,
    502,
  );
  return response;
}
