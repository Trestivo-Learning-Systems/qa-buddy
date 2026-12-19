import { requireValid } from './http.mjs';

export function deliveryResultIndex(results, delivery) {
  // Older receipts only recorded the round. Its last result followed any sign-in pauses.
  const index = results?.findLastIndex((entry) => entry.round === delivery.round &&
    (delivery.runId == null || entry.runId === delivery.runId));
  requireValid(index >= 0, 'The failed delivery has no saved result.', 409);
  return index;
}

function checkRound(item, action, round) {
  requireValid(
    round === item.round &&
      (item.status === 'auth_required'
        ? ['resume', 'stop'].includes(action)
        : item.status === 'waiting' && action !== 'resume'),
    'This round is no longer waiting.',
    409,
  );
}

// Runner status may take seconds. Never reserve a database connection or the
// global campaign lock while waiting for it.
export async function claimCampaign({ transaction, read, verifyTabPlan, targets }, id, action, input, claim) {
  let snapshot;
  if (!id) {
    await verifyTabPlan(input.target, input.script, input.mode);
  } else if (['ready', 'retest', 'resume'].includes(action)) {
    snapshot = await read(id);
    checkRound(snapshot, action, input.round);
    requireValid(targets.includes(snapshot.target), 'Target no longer configured.');
    await verifyTabPlan(snapshot.target, snapshot.script, snapshot.mode);
  }

  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(504175)');
    const current = id ? await read(id, client) : undefined;
    if (snapshot || action === 'stop') checkRound(current, action, input.round);
    if (snapshot) {
      requireValid(
        current.target === snapshot.target && current.script === snapshot.script && current.mode === snapshot.mode,
        'Campaign plan changed. Review it again.',
        409,
      );
      requireValid(targets.includes(current.target), 'Target no longer configured.');
    }
    return claim(client, current);
  });
}
