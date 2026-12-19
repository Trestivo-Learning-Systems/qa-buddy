import { randomUUID } from 'node:crypto';
import { requireValid, send } from './http.mjs';
const endpoint = process.env.PACK_FIXTURE_URL;
const token = process.env.PACK_FIXTURE_TOKEN;
export const fixtureReady = Boolean(endpoint && token);
if (fixtureReady) {
  const url = new URL(endpoint);
  requireValid(
    !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))),
    'Configure HTTPS or a loopback fixture URL.',
  );
}
export function fixturePolicy(input, ready = fixtureReady) {
  const method = input.fixture || 'none';
  requireValid(['none', 'disposable', 'managed'].includes(method), 'Unknown test data policy.');
  requireValid(method !== 'managed' || ready, 'Configure a fixture service on the runner.');
  const changes = /(?:^|[|:\n])\s*(?:click(?:-image)?|choose|fill|upload) /i.test(input.script);
  requireValid(
    !(changes && (input.limit > 1 || input.profiles?.length) && method === 'none'),
    'Confirm disposable test data or use managed setup and cleanup before repeating actions.',
  );
  return method;
}
export async function withFixture(item, execute, post = send, persist = async () => {}) {
  const namespace = 'qa-' + randomUUID();
  const payload = { campaign: item.id, round: item.round, namespace, target: item.target };
  async function notify(action) {
    try {
      const response = await post(
        endpoint,
        { ...payload, action },
        { authorization: 'Bearer ' + token, 'idempotency-key': namespace + '-' + action },
      );
      const receipt = await response.json();
      if (receipt.namespace !== namespace || receipt.action !== action || receipt.ok !== true)
        throw Error('No receipt');
    } catch {
      throw Error(
        'Test data ' +
          action +
          ' could not be confirmed for ' +
          namespace +
          '. Check the fixture service before retrying.',
      );
    }
  }
  const managed = item.fixture === 'managed';
  if (managed) requireValid(fixtureReady || post !== send, 'The configured fixture service is unavailable.');
  // Only substitute the generated identifier in approved step values.
  const executePlan = () => execute({ ...item, fixtureId: namespace });
  if (!managed) return executePlan();
  item.fixtureReceipt = { namespace, round: item.round, cleaned: false };
  await persist(item);
  try {
    await notify('setup');
    return await executePlan();
  } finally {
    await notify('cleanup');
    item.fixtureReceipt.cleaned = true;
  }
}

// A completed plan can contain partial row evidence and a safety warning.
// If cleanup then fails, send that evidence through normal campaign ingestion
// with a terminal interruption. A fresh setup on auth resume would orphan it.
export async function withCampaignFixture(item, execute, post, persist) {
  let execution;
  try {
    return await withFixture(item, async (plan) => {
      execution = await execute(plan);
      return execution;
    }, post, persist);
  } catch (cleanup) {
    if (!execution) throw cleanup;
    const prior = execution.interruption;
    const interruption = prior
      ? new AggregateError([prior, cleanup], prior.message + ' ' + cleanup.message)
      : cleanup;
    if (prior?.unresolved) interruption.unresolved = true;
    return { ...execution, interruption };
  }
}
