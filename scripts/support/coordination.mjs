// Coordinates only reports that have the same opaque fingerprint. It deliberately
// stores no issue title, description, capture, account, or model output.
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const reportId = /^[a-f0-9-]{36}$/i;
const genericReason = 'A matching QA review is already active.';

const fingerprint = (report) => {
  if (
    !reportId.test(report?.id || '') ||
    typeof report.title !== 'string' ||
    typeof report.description !== 'string'
  )
    throw Error('A valid report is required for coordination.');
  return createHash('sha256')
    .update(
      report.title.trim().toLowerCase() +
        '\0' +
        report.description.trim().toLowerCase() +
        '\0' +
        String(report.version || '') +
        '\0' +
        createHash('sha256')
          .update(String(report.capture || ''))
          .digest('hex'),
    )
    .digest('hex');
};

const validRelease = (value) =>
  value &&
  typeof value.version === 'string' &&
  /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(value.version) &&
  value.url === 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v' + value.version;

const validResult = (value) => {
  if (!value || !['ready', 'needs-review'].includes(value.status))
    throw Error('Review returned an invalid result.');
  if (value.status === 'ready' && !validRelease(value.release))
    throw Error('Ready review lacks a verified release.');
  return {
    status: value.status,
    ...(value.release ? { release: value.release } : {}),
    ...(typeof value.reason === 'string' && value.reason.length <= 240 ? { reason: value.reason } : {}),
  };
};

async function json(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { invalid: true };
  }
}

async function atomicJson(file, value, exclusive = false) {
  const temp = file + '.' + process.pid + '.' + Math.random().toString(16).slice(2);
  await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  try {
    if (exclusive) await link(temp, file);
    else await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function activeMarker(directory, key, now) {
  const marker = await json(join(directory, 'active', key + '.json'));
  return !!(
    marker &&
    marker.fingerprint === key &&
    Number.isSafeInteger(marker.until) &&
    marker.until > now &&
    marker.until <= now + 2 * 60 * 60 * 1000
  );
}

// Order overlapping work by original local intake, never by the order in
// which expiring relay leases happen to be claimed. Completed and abandoned
// checkpoints cannot reserve files. No report content is shared between jobs.
export async function earlierCandidate({ inbox, report, files, now = Date.now }) {
  const paths = new Set(
    files?.filter((path) => /^(apps|packages|infra)\//.test(path) && !/\.(test|spec)\.[^.]+$/.test(path)),
  );
  if (!paths.size) return false;
  const received = async (id) => Date.parse((await json(join(inbox, id + '.json')))?.receivedAt);
  const start = await received(report.id);
  if (!Number.isFinite(start) || now() - start > 90 * 60_000) return false;
  const entries = new Set(await readdir(inbox));
  for (const file of entries) {
    if (!file.endsWith('.pending.json')) continue;
    const id = file.slice(0, -'.pending.json'.length);
    if (!reportId.test(id) || id === report.id || entries.has(id + '.review.json')) continue;
    const other = await received(id);
    if (!(other < start || (other === start && id < report.id))) continue;
    const audit = await json(join(inbox, id + '.codex.json'));
    const age = now() - Date.parse(audit?.updated);
    if (audit?.id !== id || !(age >= 0 && age < 90 * 60000)) continue;
    if (audit.files?.some((path) => paths.has(path))) return true;
  }
  return false;
}

// Keep one private, time-limited relay lease for a reserved manual review.
// It is valid only with the separate reviewer credential and the same relay.
// Normal claims, report files and delivery receipts never contain this lease.
export async function keepManualLease({ report, inbox, origin, claimedAt }) {
  const key = fingerprint(report);
  const directory = join(inbox, '.coordination');
  if (!(await activeMarker(directory, key, Date.now()))) return;
  const leases = join(directory, 'leases');
  await mkdir(leases, { recursive: true, mode: 0o700 });
  await atomicJson(join(leases, report.id + '.json'), {
    fingerprint: key,
    lease: report.lease,
    origin: origin.href,
    until: claimedAt + 44 * 60_000,
  });
}

export async function pendingDelivery({ inbox, origin, now = Date.now }) {
  const leases = join(inbox, '.coordination', 'leases');
  const files = await readdir(leases).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const name of files) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !reportId.test(id)) continue;
    const path = join(leases, name);
    const saved = await json(path);
    if (
      !Number.isSafeInteger(saved?.until) ||
      saved.until <= now() ||
      saved.until > now() + 44 * 60_000 ||
      !/^[A-Za-z0-9_-]{16,200}$/.test(saved.lease || '')
    ) {
      await unlink(path).catch(() => {});
      continue;
    }
    if (saved.origin !== origin.href) continue;
    const receipt = await json(join(inbox, id + '.review.json'));
    if (receipt?.status !== 'ready' || !validRelease(receipt.release)) continue;
    const report = await reportFromInbox(id, inbox);
    if (fingerprint(report) !== saved.fingerprint) continue;
    const state = await json(join(inbox, '.coordination', saved.fingerprint + '.json'));
    if (
      state?.reportId !== id ||
      state.fingerprint !== saved.fingerprint ||
      state.status !== 'ready' ||
      state.release?.url !== receipt.release.url ||
      state.release?.version !== receipt.release.version
    )
      continue;
    return { id, lease: saved.lease, release: receipt.release, path };
  }
}

export async function recordDelivery(inbox, id, status, release) {
  await atomicJson(join(inbox, id + '.delivery.json'), {
    id,
    status,
    version: release?.version,
    acceptedAt: new Date().toISOString(),
  });
}

export async function reserveIssue({ report, inbox, now = Date.now, minutes = 45 }) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120)
    throw Error('Use 1–120 reservation minutes.');
  const key = fingerprint(report);
  const directory = resolve(inbox, '.coordination');
  await mkdir(join(directory, 'active'), { recursive: true, mode: 0o700 });
  const file = join(directory, 'active', key + '.json');
  const time = Number(now());
  if (await activeMarker(directory, key, time)) throw Error('A matching issue is already reserved.');
  const old = await json(file);
  if (old && old.until <= time) await unlink(file);
  await atomicJson(file, { fingerprint: key, until: time + minutes * 60_000 }, true);
  const running = await json(join(directory, key + '.json'));
  if (running?.invalid || running?.startedAt + 3600000 > time) {
    await unlink(file);
    throw Error('A matching QA review is already active.');
  }
  return { fingerprint: key, until: time + minutes * 60_000 };
}

export async function releaseIssue({ report, inbox }) {
  const directory = resolve(inbox, '.coordination');
  const file = join(directory, 'active', fingerprint(report) + '.json');
  const marker = await json(file);
  if (!marker || marker.fingerprint !== fingerprint(report)) return false;
  await unlink(file);
  return true;
}

// A staged result is deliberately local.  It is consumed by worker.mjs on the
// next leased claim, so a manual operator never needs a relay lease or a
// second credential to finish a checkpointed review.
export async function stageManualResult({ report, inbox, result, now = Date.now }) {
  const checked = validResult(result);
  if (checked.status !== 'ready') throw Error('Only a verified ready result can be staged.');
  const key = fingerprint(report);
  const directory = resolve(inbox, '.coordination');
  const time = Number(now());
  if (!Number.isSafeInteger(time)) throw Error('Invalid coordination clock.');
  if (!(await activeMarker(directory, key, time)))
    throw Error('A current manual reservation is required to stage a result.');

  const receipt = join(resolve(inbox), report.id + '.review.json');
  const existingReceipt = await json(receipt);
  if (existingReceipt) throw Error('A local review receipt already exists.');
  const stateFile = join(directory, key + '.json');
  const prior = await json(stateFile);
  if (prior?.invalid) throw Error('The matching coordination record is invalid.');
  if (prior?.fingerprint === key && Number.isSafeInteger(prior.startedAt))
    throw Error('A matching QA review is already active.');

  // Both files are private.  Establish the shared result first.  A competing
  // result must fail before this exact report receives a ready receipt.
  try {
    await atomicJson(
      stateFile,
      { fingerprint: key, reportId: report.id, completedAt: time, ...checked },
      true,
    );
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const competing = await json(stateFile);
    if (
      !competing ||
      competing.fingerprint !== key ||
      competing.reportId !== report.id ||
      competing.status !== checked.status ||
      JSON.stringify(competing.release) !== JSON.stringify(checked.release)
    )
      throw Error('A conflicting coordination result already exists.');
  }
  // worker.mjs can use this receipt directly for the originally staged
  // report.  Exclusive writes keep another manual process from replacing it.
  await atomicJson(receipt, checked, true);
  await releaseIssue({ report, inbox });
  return { staged: true };
}

// Used after the legacy relay /complete endpoint accepted a human-reviewed
// result.  It replaces only that report's held receipt and leaves any active
// worker or a different completed result untouched.
export async function reconcileManualResult({ report, inbox, result, now = Date.now }) {
  const checked = validResult(result);
  const key = fingerprint(report);
  const directory = resolve(inbox, '.coordination');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stateFile = join(directory, key + '.json');
  const prior = await json(stateFile);
  if (prior?.invalid) throw Error('The matching coordination record is invalid.');
  if (prior?.fingerprint === key && Number.isSafeInteger(prior.startedAt))
    throw Error('A matching QA review is already active.');
  if (prior?.status === 'ready') throw Error('A verified result already exists.');
  if (
    prior?.fingerprint === key &&
    ['ready', 'needs-review'].includes(prior.status) &&
    prior.reportId !== report.id
  )
    throw Error('A conflicting completed result already exists.');
  const receipt = join(resolve(inbox), report.id + '.review.json');
  const old = await json(receipt);
  if (old?.invalid || (old && old.status !== 'needs-review'))
    throw Error('The local receipt cannot be reconciled.');
  await atomicJson(receipt, checked);
  await atomicJson(stateFile, {
    fingerprint: key,
    reportId: report.id,
    completedAt: Number(now()),
    ...checked,
  });
  return { reconciled: true };
}

/**
 * Serializes matching issue reports. A deferred result means the caller must
 * retain its relay lease and retry later, rather than resolving another run.
 */
export async function withIssueLock(
  { report, inbox, now = Date.now, staleMs = 60 * 60 * 1000, active = activeMarker },
  review,
) {
  if (typeof review !== 'function') throw Error('A review function is required.');
  const key = fingerprint(report);
  const directory = resolve(inbox, '.coordination');
  await mkdir(join(directory, 'active'), { recursive: true, mode: 0o700 });
  const file = join(directory, key + '.json');
  const time = Number(now());
  if (!Number.isSafeInteger(time) || !Number.isSafeInteger(staleMs) || staleMs < 60_000)
    throw Error('Invalid coordination clock.');
  if (await active(directory, key, time)) return { deferred: true, reason: genericReason };

  for (let attempt = 0; attempt < 3; attempt++) {
    const prior = await json(file);
    if (prior?.status === 'needs-review' && prior.reportId !== report.id) {
      await unlink(file).catch(() => {});
      continue;
    }
    if (prior?.fingerprint === key && ['ready', 'needs-review'].includes(prior.status))
      return { ...validResult(prior), duplicate: true };
    if (
      prior &&
      prior.invalid !== true &&
      prior.fingerprint === key &&
      Number.isSafeInteger(prior.startedAt)
    ) {
      if (prior.startedAt + staleMs > time || (await active(directory, key, time)))
        return { deferred: true, reason: genericReason };
      await unlink(file).catch(() => {});
      continue;
    }
    if (prior?.invalid) return { deferred: true, reason: genericReason };
    try {
      await atomicJson(file, { fingerprint: key, startedAt: time, reportId: report.id }, true);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      if (await active(directory, key, Number(now()))) {
        await unlink(file);
        return { deferred: true, reason: genericReason };
      }
      const outcome = await review();
      if (outcome?.deferred === true) {
        // A checkpoint is not a completed result. Let the relay re-lease it.
        await unlink(file);
        return outcome;
      }
      const result = validResult(outcome);
      await atomicJson(file, {
        fingerprint: key,
        reportId: report.id,
        completedAt: Number(now()),
        ...result,
      });
      return { ...result, primary: true };
    } catch (error) {
      await unlink(file).catch(() => {});
      throw error;
    }
  }
  return { deferred: true, reason: genericReason };
}

export const issueFingerprint = fingerprint;

async function reportFromInbox(id, inbox) {
  if (!reportId.test(id)) throw Error('Provide an issue UUID.');
  const report = await json(join(resolve(inbox), id + '.json'));
  if (!report || report.invalid || report.id !== id) throw Error('No matching private inbox record.');
  return report;
}

async function command() {
  const [action, id, inbox = process.env.QA_BUDDY_SUPPORT_INBOX, minutes] = process.argv.slice(2);
  if (!inbox) throw Error('Set QA_BUDDY_SUPPORT_INBOX or provide an inbox path.');
  const report = await reportFromInbox(id, inbox);
  if (action === 'reserve') {
    const reserved = await reserveIssue({ report, inbox, minutes: minutes == null ? 45 : Number(minutes) });
    console.log(JSON.stringify({ reserved: true, until: new Date(reserved.until).toISOString() }));
    return;
  }
  if (action === 'release') {
    console.log(JSON.stringify({ released: await releaseIssue({ report, inbox }) }));
    return;
  }
  throw Error('Use reserve ISSUE_UUID [INBOX] [MINUTES] or release ISSUE_UUID [INBOX].');
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href))
  command().catch((error) => {
    console.error('Issue coordination failed.', error.message);
    process.exitCode = 2;
  });
