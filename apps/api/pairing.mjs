import { outbound, relay, runnerRequest, supportsOutbound } from './outbound.mjs';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  targets,
  lookup,
  pairedRunner,
  pairedRunners,
  registerPairedRunner,
  runnerActive,
  runnerToken,
  unregisterPairedRunner,
} from './sessions.mjs';
import { requireValid } from './http.mjs';
import { publicProfiles } from '../runner/catalog.mjs';

const pending = new Map();
const tunnels = new Map();
const tunnelIntent = new Map();
const unavailable = new Map();
const file = resolve('data/paired-runners.enc');
let restored = false;
let restoreFailure;
const code = () => randomBytes(16).toString('hex').toUpperCase();
const tunnelHosts = () =>
  new Set(
    (process.env.PACK_RUNNER_SSH_HOSTS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );
const launchTunnel = (host, localPort, remotePort) =>
  spawn(
    'ssh',
    [
      '-N',
      '-o',
      'BatchMode=yes',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ConnectTimeout=8',
      '-o',
      'ControlMaster=no',
      '-o',
      'ControlPath=none',
      '-o',
      'ForkAfterAuthentication=no',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=2',
      '-L',
      `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      host,
    ],
    { stdio: 'ignore' },
  );
let tunnelLauncher = launchTunnel;

export function setTunnelLauncherForTest(next) {
  tunnelLauncher = next || launchTunnel;
}

function key() {
  const raw = process.env.PACK_AUTH_STATE_KEY;
  if (!raw) return null;
  const bytes = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return bytes.length === 32 ? bytes : null;
}
function endpoint(value) {
  requireValid(typeof value === 'string' && URL.canParse(value), 'Use a loopback tunnel endpoint.');
  const url = new URL(value);
  requireValid(
    url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      url.pathname === '/' &&
      url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'Use a plain loopback tunnel endpoint.',
  );
  return url.href;
}
function tunnel(value) {
  if (!value) return null;
  requireValid(value && typeof value === 'object' && !Array.isArray(value), 'Invalid SSH tunnel settings.');
  const host = String(value.host || '');
  const remotePort = Number(value.remotePort || 4180);
  const localPort = value.localPort === undefined ? undefined : Number(value.localPort);
  requireValid(
    /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(host) && tunnelHosts().has(host),
    'Choose an SSH host alias configured in PACK_RUNNER_SSH_HOSTS.',
  );
  requireValid(
    Number.isInteger(remotePort) && remotePort >= 1024 && remotePort <= 65535,
    'Choose a valid runner port.',
  );
  requireValid(
    localPort === undefined || (Number.isInteger(localPort) && localPort >= 1024 && localPort <= 65535),
    'Invalid local tunnel port.',
  );
  return { host, remotePort, ...(localPort === undefined ? {} : { localPort }) };
}
function pendingAddress(record) {
  if (record.endpoint === outbound) return outbound + record.id;
  return record.endpoint || `ssh:${record.tunnel.host}:${record.tunnel.remotePort}`;
}
async function reservePort(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port || 0, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return actual;
}
function loopbackReady(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(250);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}
async function waitForTunnel(state) {
  const deadline = Date.now() + 12000;
  while (!state.stopped && !state.failed && Date.now() < deadline) {
    if (state.ready && state.child) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  requireValid(false, 'Managed SSH tunnel did not become ready. Check its approved host and key.', 503);
}
function revokeTunnelBackend(state) {
  if (tunnels.get(state.target) !== state || !pairedRunner(state.target)) return;
  const app = lookup(state.target);
  delete app.public.backend;
  if (app.verification) delete app.verification.previousBackend;
}
function stopTunnel(target) {
  const current = tunnels.get(target);
  if (!current) return;
  revokeTunnelBackend(current);
  current.stopped = true;
  clearTimeout(current.timer);
  current.child?.kill();
  tunnels.delete(target);
}
async function startTunnel(target, settings, wait = true) {
  stopTunnel(target);
  let localPort;
  try {
    localPort = await reservePort(settings.localPort);
  } catch {
    requireValid(!settings.localPort, 'The requested local SSH tunnel port is already in use.', 409);
    localPort = await reservePort();
  }
  const state = {
    target,
    settings: { ...settings, localPort },
    attempts: 0,
    stopped: false,
    failed: false,
    child: null,
    timer: null,
  };
  tunnels.set(target, state);
  const launch = () => {
    if (state.stopped) return;
    state.attempts++;
    const child = tunnelLauncher(state.settings.host, state.settings.localPort, state.settings.remotePort);
    state.child = child;
    state.ready = false;
    // Do not dispatch runner credentials while a forward is starting or reconnecting.
    const deadline = Date.now() + 10000;
    async function check() {
      if (state.stopped || state.child !== child) return;
      const ready = await loopbackReady(localPort);
      if (state.stopped || state.child !== child) return;
      if (ready) state.ready = true;
      else if (Date.now() >= deadline) child.kill();
      else state.timer = setTimeout(check, 100);
    }
    state.timer = setTimeout(check, 100);
    child.once('error', () => retry());
    child.once('exit', () => retry());
    function retry() {
      if (state.stopped || state.child !== child) return;
      clearTimeout(state.timer);
      state.ready = false;
      revokeTunnelBackend(state);
      state.child = null;
      if (state.attempts >= 4) {
        state.failed = true;
        return;
      }
      const delay = [1000, 5000, 20000][state.attempts - 1] || 20000;
      state.timer = setTimeout(launch, delay);
    }
  };
  launch();
  if (wait) await waitForTunnel(state);
  return { endpoint: `http://127.0.0.1:${localPort}/`, tunnel: state.settings };
}
export function stopPairingTunnels() {
  for (const target of [...tunnels.keys()]) stopTunnel(target);
}
function encrypt(value) {
  const secret = key();
  requireValid(secret, 'Set a valid PACK_AUTH_STATE_KEY before pairing runners.', 503);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, nonce);
  const data = Buffer.concat([
    cipher.update(JSON.stringify({ v: 1, scope: 'paired-runners', value })),
    cipher.final(),
  ]);
  return JSON.stringify({
    v: 1,
    nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}
function decrypt(input) {
  const secret = key();
  if (!secret) throw Error('PACK_AUTH_STATE_KEY is unavailable.');
  const item = JSON.parse(input);
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(item.nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(item.tag, 'base64'));
  const value = JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(item.data, 'base64')), decipher.final()]).toString(),
  );
  if (item.v !== 1 || value.v !== 1 || value.scope !== 'paired-runners' || !Array.isArray(value.value))
    throw Error('Invalid pairing store.');
  return value.value;
}
async function save() {
  const temporary = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  await mkdir(resolve('data'), { recursive: true, mode: 0o700 });
  try {
    const records = new Map(unavailable);
    for (const runner of pairedRunners()) {
      records.set('app:' + runner.id, {
        ...runner,
        ...(tunnelIntent.has('app:' + runner.id) ? { tunnel: tunnelIntent.get('app:' + runner.id) } : {}),
      });
    }
    await writeFile(temporary, encrypt([...records.values()]), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
function managedGuard(target) {
  return () => {
    const state = tunnels.get(target);
    return Boolean(state?.ready && state.child && !state.stopped);
  };
}
export async function restorePairings() {
  if (restored) return;
  restored = true;
  try {
    for (const item of decrypt(await readFile(file, 'utf8'))) {
      // Older stores may include a backend from a previous runner process.
      delete item.backend;
      try {
        if (item.tunnel) {
          // A disconnected desktop must not delay dashboard startup.
          const started = await startTunnel('app:' + item.id, tunnel(item.tunnel), false);
          item.endpoint = started.endpoint;
          tunnelIntent.set('app:' + item.id, {
            host: started.tunnel.host,
            remotePort: started.tunnel.remotePort,
          });
        }
        if (item.endpoint === outbound) await relay('restore', { token: item.token });
        registerPairedRunner({
          ...item,
          connectionReady: item.tunnel ? managedGuard('app:' + item.id) : undefined,
        });
      } catch {
        if (item.endpoint === outbound && supportsOutbound)
          await relay('remove', { token: item.token }).catch(() => {});
        stopTunnel('app:' + item.id);
        tunnelIntent.delete('app:' + item.id);
        // A configuration change must not overwrite a still-encrypted pairing record.
        unavailable.set('app:' + item.id, item);
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT')
      restoreFailure =
        'Existing paired-runner storage cannot be read. Restore its matching PACK_AUTH_STATE_KEY or back it up before removal.';
  }
}
async function pair(entry) {
  const response = await fetch(new URL('/pair', entry.endpoint), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { 'x-qa-pair-code': entry.code, 'x-qa-app-id': entry.id, 'x-qa-app-kind': entry.kind },
  }).catch((cause) => {
    const error = Object.assign(new Error('Runner unavailable. Check the tunnel and code.'), { status: 503 });
    // A refused local connection cannot have delivered a one-time code, so the UI may retry it.
    if (cause?.cause?.code === 'ECONNREFUSED') error.retryable = true;
    throw error;
  });
  const data = await response.json().catch(() => ({}));
  requireValid(
    response.ok && data.ok && typeof data.token === 'string',
    data.error || 'Runner rejected pairing.',
    response.ok ? 502 : response.status,
  );
  return data.token;
}
async function verify(app, tunnelTarget) {
  // Status is evidence only for the forward that carried the request.
  const child = tunnelTarget && tunnels.get(tunnelTarget)?.child;
  if (tunnelTarget) requireValid(managedGuard(tunnelTarget)(), 'Managed SSH tunnel is offline.', 503);
  const response = await runnerRequest(app, app.token, { path: '/status', id: app.id }).catch((error) => {
    if (error.status) throw error;
    requireValid(false, 'Runner unavailable. Check the tunnel.', 503);
  });
  const data = await response.json().catch(() => ({}));
  if (tunnelTarget)
    requireValid(
      child && tunnels.get(tunnelTarget)?.child === child && managedGuard(tunnelTarget)(),
      'Managed SSH tunnel changed. Verify again.',
      503,
    );
  requireValid(
    response.ok && data?.ok === true && Array.isArray(data.targets),
    typeof data?.error === 'string' && data.error ? data.error : 'Runner status failed.',
    response.ok ? 502 : response.status,
  );
  // Runner application IDs are unique across kinds. Never resolve conflicts by list order.
  const matches = data.targets.filter((item) => item?.id === app.id);
  requireValid(matches.length <= 1, 'Runner status contains duplicate application IDs.', 502);
  const target = matches[0]?.kind === app.kind ? matches[0] : undefined;
  const profiles = target
    ? publicProfiles(
        { id: app.id, kind: app.kind, path: app.endpoint, profiles: target.profiles || [] },
        true,
      )
    : [];
  requireValid(
    !target ||
      (Array.isArray(target.templates) &&
        target.templates.every((name) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(name))),
    'Runner returned invalid templates.',
    502,
  );
  const ready = Array.isArray(data.issues) && data.issues.length === 0;
  const issues = Array.isArray(data.issues)
    ? data.issues.filter((v) => typeof v === 'string' && v.trim()).slice(0, 5)
    : [];
  if (app.kind === 'windows' && target && !ready && !issues.length)
    issues.push('Windows runner readiness could not be confirmed. Verify the runner again.');
  return {
    ok: true,
    busy: !!data.busy,
    configured: !!target,
    issues,
    profiles,
    backend: app.kind === 'windows' && ready && ['uia2', 'uia3'].includes(target?.backend) ? target.backend : undefined,
    templates: target?.templates || [],
  };
}
let mutating = false;
async function changeRegistry(change) {
  requireValid(!mutating, 'Wait for the other runner change to finish.', 409);
  mutating = true;
  try {
    return await change();
  } finally {
    mutating = false;
  }
}
// Planning may read status but must never start or repair a managed tunnel.
export async function planningBackend(target) {
  const app = lookup(target);
  requireValid(app.public.kind === 'windows' && app.public.remote, 'Select a remote Windows target.');
  const { backend } = await verifyRegistered(target, false);
  return { backend };
}

async function verifyRegistered(target, reconnect) {
  requireValid(
    !unavailable.has(target),
    'Restore the approved SSH host or resolve the duplicate application ID, then restart QA Buddy.',
    503,
  );
  const runner = pairedRunner(target);
  requireValid(runner || !reconnect, 'Runner is not paired.', 404);
  const app = lookup(target);
  // Hide pending readiness from new plans. An already validated campaign
  // can still compare its live lease against the last confirmed status.
  let attempt;
  if (app.kind === 'windows') {
    attempt = {
      previousBackend: app.public.backend ?? app.verification?.previousBackend,
      done: Promise.withResolvers(),
    };
    if (app.verification) app.verification.superseded = true;
    app.verification = attempt;
    delete app.public.backend;
  }
  try {
    if (reconnect && tunnelIntent.has(target)) {
      const state = tunnels.get(target);
      if (state?.failed) {
        await startTunnel(
          target,
          { ...tunnelIntent.get(target), localPort: Number(new URL(runner.endpoint).port) },
          false,
        );
      }
      const current = tunnels.get(target);
      requireValid(current, 'Managed SSH tunnel is unavailable.', 503);
      await waitForTunnel(current);
    }
    const result = await verify(
      runner ?? { id: app.id, kind: app.kind, endpoint: app.endpoint, token: runnerToken(app) },
      tunnelIntent.has(target) && target,
    );
    // A newer check owns publication. Earlier callers can use a matching
    // confirmed backend, but cannot restore readiness after failure or revocation.
    while (attempt?.superseded && app.verification) await app.verification.done.promise;
    const current = attempt && app.verification === attempt;
    const confirmed = attempt?.superseded && result.backend && app.public.backend === result.backend;
    requireValid(
      pairedRunner(target) === runner && lookup(target) === app && (!attempt || current || confirmed),
      'Runner pairing or verification changed. Verify again.',
      409,
    );
    if (current && result.backend) app.public.backend = result.backend;
    return result;
  } finally {
    if (attempt && app.verification === attempt) delete app.verification;
    attempt?.done.resolve();
  }
}

export async function pairing(path, input = {}) {
  await restorePairings();
  requireValid(!restoreFailure, restoreFailure, 503);
  if (path === '/api/pairing')
    return {
      outbound: supportsOutbound,
      managedHosts: [...tunnelHosts()],
      runners: [...pairedRunners(), ...unavailable.values()].map(({ id, label, kind, runner }) => ({
        target: 'app:' + id,
        label,
        kind,
        runner: unavailable.has('app:' + id)
          ? 'Unavailable · check server mode, SSH alias or application ID'
          : tunnelIntent.has('app:' + id)
            ? 'Managed SSH · ' + (managedGuard('app:' + id)() ? 'connected' : 'offline')
            : runner,
      })),
    };
  if (path === '/api/pairing/start') {
    requireValid(key(), 'Set a valid PACK_AUTH_STATE_KEY before pairing runners.', 503);
    const id = String(input.id || '').trim();
    const managedTunnel = tunnel(input.tunnel);
    const connect = input.outbound === true;
    if (connect) requireValid(supportsOutbound && !managedTunnel && !input.endpoint, 'Use outbound HTTPS on a team server without a tunnel endpoint.');
    const record = {
      id,
      label: String(input.label || id).trim(),
      kind: input.kind,
      endpoint: connect ? outbound : managedTunnel ? undefined : endpoint(input.endpoint),
      tunnel: managedTunnel,
      code: code(),
      expires: Date.now() + 600000,
    };
    requireValid(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id), 'Use a valid application ID.');
    requireValid(record.label.length > 0 && record.label.length <= 80, 'Use a short runner label.');
    requireValid(
      ['windows', 'macos', 'web', 'electron'].includes(record.kind),
      'Choose a supported application type.',
    );
    requireValid(
      connect || managedTunnel || input.endpoint,
      'Provide a loopback tunnel endpoint or choose a managed SSH host.',
    );
    requireValid(
      !targets.includes('app:' + id) && !unavailable.has('app:' + id),
      'This application ID is already registered.',
      409,
    );
    for (const [key, item] of pending) {
      if (item.id !== id && item.expires > Date.now()) continue;
      pending.delete(key);
      if (item.endpoint === outbound) await relay('cancel', { code: key });
    }
    requireValid(pending.size < 100, 'Too many active pairing requests.', 429);
    requireValid(
      [...pending.values()].filter(
        (item) => pendingAddress(item) === pendingAddress(record) && item.expires > Date.now(),
      ).length < 3,
      'Too many active codes for this runner. Wait for expiration.',
      429,
    );
    if (connect) await relay('prepare', { code: record.code, id, kind: record.kind });
    pending.set(record.code, record);
    return {
      code: record.code,
      expiresAt: new Date(record.expires).toISOString(),
      runnerEnv: 'PACK_RUNNER_PAIR_CODE',
    };
  }
  if (path === '/api/pairing/finish') {
    return changeRegistry(async () => {
      const record = pending.get(String(input.code || '').trim());
      requireValid(record && record.expires > Date.now(), 'Pairing code expired. Start again.', 410);
      let tunnelState, token;
      try {
        if (record.tunnel) {
          const started = await startTunnel('pending:' + record.code, record.tunnel);
          record.endpoint = started.endpoint;
          tunnelState = started.tunnel;
        }
        token = record.endpoint === outbound ? await relay('claim', { code: record.code }) : await pair(record);
        if (tunnelState)
          requireValid(managedGuard('pending:' + record.code)(), 'Managed SSH tunnel stopped.', 503);
        const readiness = await verify({ ...record, token }, tunnelState && 'pending:' + record.code);
        requireValid(
          readiness.configured,
          'Runner does not have the requested application ID and type.',
          409,
        );
        const runner = registerPairedRunner({
          ...record,
          ...(record.endpoint === outbound ? { runner: 'Outbound HTTPS' } : {}),
          token,
          connectionReady: tunnelState ? managedGuard('app:' + record.id) : undefined,
          profiles: readiness.profiles,
          backend: readiness.backend,
          templates: readiness.templates,
        });
        if (tunnelState) {
          const activeTunnel = tunnels.get('pending:' + record.code);
          requireValid(activeTunnel, 'Managed SSH tunnel stopped before pairing completed.', 503);
          tunnels.delete('pending:' + record.code);
          activeTunnel.target = runner.target;
          tunnels.set(runner.target, activeTunnel);
          tunnelIntent.set(runner.target, { host: tunnelState.host, remotePort: tunnelState.remotePort });
        }
        try {
          await save();
        } catch (error) {
          unregisterPairedRunner(runner.target);
          tunnelIntent.delete(runner.target);
          stopTunnel(runner.target);
          throw error;
        }
        pending.delete(record.code);
        return { runner };
      } catch (error) {
        if (record.endpoint === outbound && token) await relay('remove', { token });
        stopTunnel('pending:' + record.code);
        // Retry only when no exchange occurred (loopback refusal or outbound client not connected).
        if (!error.retryable) pending.delete(record.code);
        throw error;
      }
    });
  }
  if (path === '/api/pairing/verify') {
    return verifyRegistered(input.target, true);
  }
  if (path === '/api/pairing/disconnect') {
    return changeRegistry(async () => {
      const target = String(input.target || '');
      if (unavailable.has(target)) {
        const entry = unavailable.get(target);
        unavailable.delete(target);
        try {
          await save();
        } catch (error) {
          unavailable.set(target, entry);
          throw error;
        }
        return { ok: true };
      }
      const previous = pairedRunner(target);
      const previousTunnel = tunnelIntent.get(target);
      requireValid(!runnerActive(target), 'Runner is busy. Finish the current session first.', 409);
      unregisterPairedRunner(target);
      tunnelIntent.delete(target);
      try {
        await save();
      } catch (error) {
        registerPairedRunner({
          ...previous,
          connectionReady: previousTunnel ? managedGuard(target) : undefined,
        });
        if (previousTunnel) tunnelIntent.set(target, previousTunnel);
        throw error;
      }
      if (previous.endpoint === outbound) await relay('remove', { token: previous.token });
      stopTunnel(target);
      return { ok: true };
    });
  }
  requireValid(false, 'Unknown pairing action.', 404);
}

// Central workers exchange assignments through the parent's private IPC channel only.
// Never put a pairing credential in an HTTP response or the central database.
export async function projectRunner(target, record) {
  await restorePairings();
  requireValid(!restoreFailure, restoreFailure, 503);
  if (!record) {
    const existing = pairedRunner(target);
    requireValid(existing, 'Choose a connected runner.', 404);
    return { ...existing, tunnel: tunnelIntent.get(target) };
  }
  return changeRegistry(async () => {
    requireValid(
      target === 'app:' + record.id && !targets.includes(target) && !unavailable.has(target),
      'Runner already assigned.',
      409,
    );
    let registered = false;
    try {
      if (record.tunnel) {
        const managed = await startTunnel(target, tunnel(record.tunnel));
        record.endpoint = managed.endpoint;
        tunnelIntent.set(target, record.tunnel);
      }
      if (record.endpoint === outbound) await relay('restore', { token: record.token });
      const result = await verify(record, record.tunnel && target);
      requireValid(result.configured, 'Runner application unavailable.', 409);
      registerPairedRunner({
        ...record,
        profiles: result.profiles,
        backend: result.backend,
        templates: result.templates,
        connectionReady: record.tunnel ? managedGuard(target) : undefined,
      });
      registered = true;
      await save();
      return { assigned: true };
    } catch (error) {
      if (registered) unregisterPairedRunner(target);
      if (record.endpoint === outbound) await relay('remove', { token: record.token });
      tunnelIntent.delete(target);
      stopTunnel(target);
      throw error;
    }
  });
}
