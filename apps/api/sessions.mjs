import {videoPolicy,keepVideo} from './video-policy.mjs';
import { outbound, runnerRequest, supportsOutbound } from './outbound.mjs';
import { loadOutcomes } from './outcomes.mjs';
import { beginTask, advanceTask, inspectOutcome } from './goal-task.mjs';
import { interpretScreen } from './screen-advice.mjs';
import { windowsDecision, sessionMap, exploreGoal, inspectShortcut, selectRecordingWindow, navigateRoute, screenOf, verifyTransition } from './navigation.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { loadCatalog, validUrl } from '../runner/catalog.mjs';
import { observeWindowsBackend } from '../runner/step-syntax.mjs';
import { checkStep, assertion } from '../runner/steps.mjs';
import { windowsIdentityMessage, windowsDestinationMessage, shortcutEvidence, shortcutMessage } from '../runner/auth.mjs';
import { requireValid } from './http.mjs';

import { showChallenge, clearChallenge, rememberChallenge, promptText, promptKind } from './mfa.mjs';

const env = process.env;
export const demo = `http://127.0.0.1:${env.APP_PORT || 4173}/`;
const urls = [...new Set([demo, ...(env.PACK_TARGETS || '').split(',').filter(Boolean).map(validUrl)])];
// These reserved names always refer to the local fixture's public demo credentials.
Object.assign(env, {
  PACK_AUTH_DEMO_MANAGER: 'manager',
  PACK_AUTH_DEMO_READER: 'reader',
  PACK_AUTH_DEMO_OPERATOR: 'operator',
  PACK_AUTH_DEMO_PIN: 'coffee',
});
const staffProfiles = ['Manager', 'Reader'].map((label) => ({
  id: label.toLowerCase(),
  label,
  method: 'password',
  usernameEnv: 'PACK_AUTH_DEMO_' + label.toUpperCase(),
  passwordEnv: 'PACK_AUTH_DEMO_PIN',
  usernameLabel: 'Account',
  passwordLabel: 'Password',
  submitLabel: 'Sign in',
  verifyText: label + ' account',
}));
staffProfiles.push({
  ...staffProfiles[0],
  id: 'operator',
  label: 'Operator · simulated approval',
  usernameEnv: 'PACK_AUTH_DEMO_OPERATOR',
  verifyText: 'Operator account',
  mfa: true,
  challenge: 'push',
});
staffProfiles.push({
  id: 'interactive',
  label: 'Manual reader',
  method: 'interactive',
  verifyText: 'Reader account',
});
const registry = [
  ...urls.map((path) => ({
    kind: 'web',
    path,
    public: { target: path, kind: 'web', runner: 'Local', label: path, remote: false, templates: [] },
  })),
  ...loadCatalog(),
  {
    id: 'staff-demo',
    kind: 'web',
    path: demo + 'staff',
    profiles: staffProfiles,
    public: {
      target: 'app:staff-demo',
      kind: 'web',
      runner: 'Local',
      label: 'Coffee staff · sign-in demo',
      remote: false,
      templates: [],
      profiles: staffProfiles.map(({ id, label, method, mfa, challenge }) => ({
        id,
        label,
        method,
        mfa,
        challenge,
      })),
    },
  },
];
const paired = new Map();
export const outcomes = loadOutcomes();
for (const app of registry)
  app.public.outcomes = outcomes
    .filter((r) => r.target === app.public.target)
    .map(({ name, type }) => ({ name, type }));
export const apps = registry.map((app) => app.public);
export const targets = apps.map((app) => app.target);
requireValid(new Set(targets).size === targets.length, 'The application ID staff-demo is reserved.');

const browsers = new Set(['chromium', 'firefox', 'webkit']);
const networks = new Set(['none', 'slow3g', 'offline']);
const locales = new Set(['', 'en-US', 'en-GB', 'fr-FR', 'de-DE', 'es-ES', 'ja-JP']);
const timezones = new Set([
  '',
  'UTC',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
]);

/**
 * Public campaign options. These describe test conditions only. Secrets,
 * arbitrary upload paths and destructive network controls are intentionally
 * excluded so a saved campaign can be reviewed safely.
 */
export function normalizeTestOptions(value = {}) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value), 'Invalid test options.');
  const browser = value.browser || 'chromium';
  const network = value.network || 'none';
  const locale = value.locale || '';
  const timezone = value.timezone || '';
  requireValid(browsers.has(browser), 'Choose Chromium, Firefox or WebKit.');
  requireValid(networks.has(network), 'Choose a supported network condition.');
  requireValid(locales.has(locale), 'Choose a supported locale.');
  requireValid(timezones.has(timezone), 'Choose a supported timezone.');
  const requested = value.checks && typeof value.checks === 'object' ? value.checks : {};
  return {
    browser,
    network,
    locale,
    timezone,
    checks: {
      accessibility: Boolean(requested.accessibility),
      visual: Boolean(requested.visual),
      performance: Boolean(requested.performance),
      api: Boolean(requested.api),
    },
  };
}
export function registerSite({ id, label, url, login_origins }) {
  const target = 'app:' + id;
  requireValid(!targets.includes(target), 'This site ID already exists.', 409);
  const info = {
    target,
    kind: 'web',
    label,
    url,
    runner: 'Local',
    remote: false,
    templates: [],
    profiles: [],
    outcomes: outcomes.filter((r) => r.target === target).map(({ name, type }) => ({ name, type })),
    canCreateProfile: true,
  };
  registry.push({
    id,
    path: url,
    kind: 'web',
    profiles: [],
    allowedLoginOrigins: login_origins,
    public: info,
  });
  apps.push(info);
  targets.push(target);
  return target;
}
export function registerPairedRunner({
  id,
  label,
  kind,
  endpoint,
  token,
  runner = 'Paired runner',
  connectionReady,
  profiles = [],
  templates = [],
  backend,
}) {
  requireValid(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id), 'Use a valid application ID.');
  requireValid(
    ['windows', 'macos', 'web', 'electron'].includes(kind),
    'Choose a supported application type.',
  );
  requireValid(typeof token === 'string' && token.length >= 24, 'Runner returned an invalid token.');
  const target = 'app:' + id;
  requireValid(!targets.includes(target), 'This application ID is already registered.', 409);
  const url = new URL(endpoint);
  requireValid(
    (supportsOutbound && endpoint === outbound) ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/' && url.port),
    'Use a loopback tunnel endpoint.',
  );
  requireValid(
    Array.isArray(templates) && templates.every((name) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(name)),
    'Runner returned invalid templates.',
  );
  const info = { target, kind, label, runner, remote: true, templates, profiles, outcomes: [] };
  if (kind === 'windows' && ['uia2', 'uia3'].includes(backend)) info.backend = backend;
  registry.push({ id, kind, endpoint: url.href, public: info, paired: true, connectionReady });
  // Backend evidence belongs only to the live catalog, never the saved pairing.
  paired.set(target, { id, label, kind, endpoint: url.href, token, runner, profiles, templates });
  apps.push(info);
  targets.push(target);
  return info;
}
export function pairedRunners() {
  return [...paired.values()];
}
export function pairedRunner(target) {
  return paired.get(target);
}
export function unregisterPairedRunner(target) {
  const index = registry.findIndex((app) => app.public.target === target && app.paired);
  requireValid(index >= 0, 'Only a runner paired in this session can be disconnected.', 404);
  const [app] = registry.splice(index, 1);
  paired.delete(target);
  apps.splice(
    apps.findIndex((entry) => entry.target === target),
    1,
  );
  targets.splice(targets.indexOf(target), 1);
}
export function runnerActive(target) {
  const app = registry.find((entry) => entry.public.target === target);
  return !!app && active.has(runnerKey(target));
}
export function lookup(target) {
  const app = registry.find((a) => a.public.target === target);
  requireValid(app, 'Select an approved target.');
  return app;
}
export function selectedProfiles(target, profiles = []) {
  const configured = lookup(target).public.profiles || [];
  requireValid(
    Array.isArray(profiles) &&
      profiles.length <= 8 &&
      new Set(profiles).size === profiles.length &&
      profiles.every((id) => configured.some((p) => p.id === id)),
    'Choose up to eight distinct authentication profiles configured for this application.',
  );
  return profiles;
}

export function factors(target, profiles = []) {
  return (lookup(target).public.profiles || []).filter((p) => p.mfa && profiles.includes(p.id));
}
export function authError(profile, challenge, identityReason, destinationStatus) {
  const reason = windowsIdentityMessage(identityReason);
  const destination = windowsDestinationMessage(destinationStatus);
  if (reason || destination)
    return Object.assign(Error([destination, 'Windows authentication required.', reason].filter(Boolean).join(' ')), {
      authRequired: true, status: 409, profile,
      identityReason: reason ? identityReason : undefined,
      destinationStatus: destination ? destinationStatus : undefined,
    });
  return Object.assign(
    Error(
      challenge
        ? '2FA required for ' + profile + '. ' + promptText(challenge)
        : 'Authentication required for ' + profile + '. Verify the profile in Connections before retrying.',
    ),
    { authRequired: true, status: 409, profile, challenge },
  );
}

export function runnerToken(app) {
  const token = app.paired ? paired.get(app.public.target)?.token : env[app.tokenEnv];
  requireValid(typeof token === 'string' && token.length >= 24, 'Runner credential is unavailable.', 503);
  return token;
}

async function remote(app, options, signal) {
  const token = runnerToken(app);
  const request = async (payload) => {
    requireValid(!app.connectionReady || app.connectionReady(), 'Managed SSH tunnel is offline. Verify this runner in Connections.', 503);
    const response = await runnerRequest(app, token, { path: '/session', input: payload },
      ['open','openExit'].includes(payload.op) && app.kind === 'windows' && options.profile
        ? 240000 : options.verify ? 210000 : 60000,
      payload.op === 'close' ? undefined : signal).catch((error) => {
      if (error.status) throw error;
      throw Error('Runner unavailable. Check the tunnel and runner service.');
    });
    const result = await response.json();
    if (result.challenge) options.onChallenge?.(promptKind(result.challenge));
    if (options.exitStep && payload.op === 'step' && !response.ok)
      throw Object.assign(Error('Exit verification failed.'), {
        status: response.status, exitAssertionRan: result.exitAssertionRan === true,
      });
    if (!response.ok && !result.authRequired && (payload.op === 'exploreShortcut' ||
        (payload.op === 'inspect' && result.shortcutEvidence != null))) {
      const evidence = shortcutEvidence(result.shortcutEvidence);
      throw Object.assign(Error(shortcutMessage(evidence)), { shortcutEvidence: evidence, focusRequired: result.focusRequired === true });
    }
    if (result.authRequired || (options.exitStep && payload.op === 'openExit' && !response.ok)) {
      const error = result.authRequired
        ? authError(options.profile, result.challenge && promptKind(result.challenge), result.identityReason, result.destinationStatus)
        : Object.assign(Error('Protected launch failed.'), { status: response.status });
      if (options.exitStep) error.exitCleanupConfirmed = result.exitCleanupConfirmed === true;
      throw error;
    }
    if (!response.ok && app.kind === 'windows' && !result.focusRequired &&
        payload.op === 'step' && windowsDestinationMessage(result.destinationStatus)) {
      const reason = windowsIdentityMessage(result.identityReason);
      const detail = windowsDestinationMessage(result.destinationStatus);
      throw Object.assign(Error(detail + ' ' + (reason || 'Outcome unknown.') + ' Inspect before retrying.'), {
        status: response.status, destinationStatus: result.destinationStatus,
        identityReason: reason ? result.identityReason : undefined,
      });
    }
    if (!response.ok && app.kind === 'windows' && result.focusRequired === true)
      throw Object.assign(Error(result.error || 'Focus the approved window.'), {
        focusRequired: true,
        stepApplied: payload.op === 'step' && result.stepApplied === true,
      });
    requireValid(response.ok, result.error || 'Runner command failed.', response.status);
    // A slow discovery probe sends empty pending heartbeats between observations.
    const observed = payload.op === 'discover'
      ? result.pending !== true || result.backend !== undefined
      : ['open', 'openExit', 'snapshot', 'inspect'].includes(payload.op);
    if (observed && app.kind === 'windows') {
      // A status response started before this observation cannot restore stale readiness.
      if (result.backend !== 'uia3') delete app.verification;
      observeWindowsBackend(app.public, result.backend);
    }
    return result;
  };
  if (options.profile)
    options.profileMethod = app.public.profiles.find((p) => p.id === options.profile).method;
  if (options.forget)
    return request({
      op: 'forget',
      id: app.id,
      kind: app.kind,
      profile: options.profile,
      mfa: !!app.public.profiles.find((p) => p.id === options.profile)?.mfa,
    });
  const { id, video, backend } = await request({ op: options.exitStep ? 'openExit' : 'open', id: app.id, kind: app.kind, ...options });
  if(options.video && video!==true){
    await request({op:'close',id});
    throw Error('Update this runner to enable video capture.');
  }
  return {
    backend,
    step: (step, verification) => verification?.shortcutStamp
      ? request({ op: 'exploreShortcut', id, step, shortcutStamp: verification.shortcutStamp, binding: verification.binding,
          destinationInput: verification.destinationInput })
      : verification?.taskStamp
      ? request({ op: 'taskStep', id, step, taskStamp: verification.taskStamp, receipt: verification.receipt })
      : verification?.navigationStamp
      ? request({ op: 'navigate', id, step, navigationStamp: verification.navigationStamp })
      : request({ op: 'step', id, step }).then(result => {
          if (options.exitStep && result.exited !== true) throw Error('Missing verified exit evidence.');
          return result;
        }),
    ...(app.kind === 'windows' ? { lookup: (name, panel) => request({ op: 'lookup', id, step: name, panel }) } : {}),
    ...(app.kind === 'windows' && options.execution === 'supervised' ? {
      windows: async () => (await request({ op: 'windows', id })).choices,
      selectWindow: async (choice) => {
        const result = await request({ op: 'selectWindow', id, choice });
        requireValid(result.selected === true, 'Window selection was not verified.');
        return { windowToken: result.windowToken, candidates: result.candidates };
      },
    } : {}),
    snapshot: (pinned = false) => request({ op: pinned ? 'inspect' : 'snapshot', id }),
    ...(options.discovery ? { discover: (choice) => request({ op: 'discover', id, choice }) } : {}),
    checkLayout: () => request({ op: 'checkLayout', id }),
    screenshot: async () => Buffer.from((await request({ op: 'screenshot', id })).image, 'base64'),
    close: (keep) => request({ op: 'close', id,keep }),
  };
}

const active = new Set();
export function runnerKey(target) {
  const app = lookup(target);
  if (env.PACK_PARALLEL_RUNNERS !== '1' || !app.public.remote) return 'local';
  return app.endpoint === outbound ? outbound + app.id : new URL(app.endpoint).origin;
}
export async function session(
  target,
  execution = 'unattended',
  mobile = false,
  profile,
  verify = false,
  testOptions = {},
  discovery = false,
  video = false,
  exitStep,
  signal,
) {
  const app = lookup(target);
  if (app.public.remote)
    requireValid(
      !(
        (testOptions.browser && testOptions.browser !== 'chromium') ||
        testOptions.locale ||
        testOptions.timezone ||
        (testOptions.network && testOptions.network !== 'none') ||
        Object.values(testOptions.checks || {}).some(Boolean)
      ),
      'Advanced web conditions require the local runner.',
    );
  const slot = runnerKey(target);
  requireValid(!active.has(slot), 'Runner busy. Finish the current session first.', 409);
  active.add(slot);
  const info = app.public.profiles?.find((p) => p.id === profile);
  let detected;
  let saved = Promise.resolve();
  function onChallenge(kind) {
    if (!info || detected === promptKind(kind)) return;
    detected = promptKind(kind);
    if (verify) showChallenge(target, profile, detected);
    const kindToSave = detected;
    saved = saved.then(() => rememberChallenge(app, profile, kindToSave));
    saved.catch(() => {});
  }
  async function guarded(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e.challenge) onChallenge(e.challenge);
      await saved;
      if (e.authRequired) throw authError(profile, detected || info?.challenge, e.identityReason, e.destinationStatus);
      throw e;
    }
  }
  try {
    if (profile !== undefined) selectedProfiles(target, [profile]);
    if (info?.mfa && verify) showChallenge(target, profile, info.challenge);
    const options = {
      execution,
      mobile,
      profile,
      verify,
      onChallenge,
      mfa: !!info?.mfa,
      discovery,
      exitStep,
      video,
      testOptions: normalizeTestOptions(testOptions),
    };
    const driver = app.public.remote
      ? await remote(app, options, signal)
      : await (await import('../runner/engine.mjs')).openSession(app, { ...options, signal });
    clearChallenge();
    try {
      await saved;
    } catch (error) {
      await driver.close();
      throw error;
    }
    let closed = false;
    return {
      ...driver,
      ...(app.kind === 'windows'
        ? { inspectDecision: (step) => guarded(() => windowsDecision(driver, step, !!profile)) }
        : {}),
      ...(driver.lookup ? { lookup: (name, panel) => guarded(() => driver.lookup(name, panel)) } : {}),
      ...(driver.windows ? {
        windows: () => guarded(() => driver.windows()),
        selectWindow: (choice) => guarded(() => driver.selectWindow(choice)),
      } : {}),
      step: (raw, recovery) => guarded(() => driver.step(raw, recovery)),
      snapshot: (pinned = false) => guarded(() => driver.snapshot(pinned)),
      checkLayout: () => guarded(() => driver.checkLayout?.()),
      quality: (options) => guarded(() => driver.quality?.(options)),
      close: async (keep) => {
        if (closed) return;
        closed = true;
        try {
          return await driver.close(keep);
        } finally {
          active.delete(slot);
        }
      },
    };
  } catch (e) {
    if (e.challenge) onChallenge(e.challenge);
    active.delete(slot);
    clearChallenge();
    await saved;
    if (exitStep) {
      const failure = e.authRequired
        ? authError(profile, detected || info?.challenge, e.identityReason, e.destinationStatus)
        : Object.assign(Error('Protected launch failed.'), { status: e.status || 502 });
      failure.exitCleanupConfirmed = e.exitCleanupConfirmed === true;
      throw failure;
    }
    if (e.authRequired) throw authError(profile, detected || info?.challenge, e.identityReason, e.destinationStatus);
    if (profile)
      throw Object.assign(
        Error('Cannot open the protected application. Check the target, runner and profile configuration.'),
        { status: e.status || 502 },
      );
    throw e;
  }
}

export async function authenticate(action, { target, profile }) {
  selectedProfiles(target, [profile]);
  const app = lookup(target);
  const info = app.public.profiles.find((p) => p.id === profile);
  const savedSession = () => info.method === 'interactive' || (info.method === 'password' && info.mfa);
  if (action === 'forget') {
    requireValid(savedSession(), 'Only interactive and 2FA profiles have saved sessions.');
    const slot = runnerKey(target);
    requireValid(!active.has(slot), 'Runner busy.', 409);
    active.add(slot);
    try {
      if (app.public.remote) await remote(app, { profile, forget: true });
      else await (await import('../runner/auth.mjs')).forgetProfile(app, profile);
    } finally {
      active.delete(slot);
    }
  } else {
    const driver = await session(target, 'unattended', false, profile, true);
    await driver.close();
    if (savedSession()) {
      const replay = await session(target, 'unattended', false, profile);
      await replay.close();
    }
  }
  return { ok: true };
}

export async function evidence(driver) {
  const file = randomUUID() + '.png';
  const png = await driver.screenshot();
  await mkdir('data/evidence', { recursive: true, mode: 0o700 });
  await writeFile('data/evidence/' + file, png, { mode: 0o600 });
  return [{ name: 'Failure screenshot', contentType: 'image/png', path: '/api/evidence/' + file }];
}

const approvals = new Map();
export function decisions() {
  return [...approvals.values()].map((a) => a.info);
}
export function pending() {
  return decisions()[0] || null;
}
export function supervise({ token, approve, choice, remember = false, note = '' }) {
  const approval = approvals.get(token);
  requireValid(
    approval && token === approval.info.token && typeof approve === 'boolean',
    'This step is no longer waiting.',
    409,
  );
  const { choices, reusable } = approval.info;
  requireValid(
    typeof note === 'string' && note.length <= 400,
    'Keep the decision note under 400 characters.',
  );
  requireValid(
    !approve || !choices || (Number.isInteger(choice) && choice >= 0 && choice < choices.length),
    'Select a listed choice.',
  );
  requireValid(
    remember === false || (remember === true && approve && reusable && note.trim()),
    'A reusable default needs an eligible choice and a reason.',
  );
  approval.finish(approve, { choice, remember, note: note.trim() });
  return { ok: true };
}
export function confirmStep(campaign, step, lane, decision = {}, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => finish(false, { note: '' });
    const finish = (ok, answer) => {
      signal?.removeEventListener('abort', stop);
      clearTimeout(timer);
      approvals.delete(token);
      if (ok) resolve(answer);
      else reject(Object.assign(Error('Supervised run stopped or timed out.'), { stopped: true, answer }));
    };
    const timer = setTimeout(() => finish(false), 300000);
    const token = randomUUID();
    signal?.addEventListener('abort', stop, { once: true });
    approvals.set(token, { info: { campaign, step, lane, ...decision, token }, finish });
  });
}
let recording,
  timer,
  busy = false;
export function isRecording(target) {
  return target
    ? active.has(runnerKey(target)) || !!(busy && !recording)
    : Boolean(active.size || recording || busy);
}
async function end() {
  clearTimeout(timer);
  const current = recording;
  recording = null;
  return current?.driver.close(keepVideo(current.video,current.issue?'failed':current.status,current.issue));
}
// The UI holds an unpredictable capability for this one opening. Long polls are
// avoided so Stop can be delivered between probes, including on outbound runners.
const discovering = new Map();
export function discoveryControl({ discoveryId, target, stop, choice }) {
  const run = discovering.get(discoveryId);
  requireValid(run && run.target === target, 'Discovery is no longer running.', 409);
  if (stop === true) run.stop = true;
  if (choice != null) {
    requireValid(
      run.choices?.some((c) => c.number === choice),
      'Select an offered window.',
    );
    run.choice = choice;
  }
  return { choices: run.choices, backend: run.backend, candidates: run.candidates, elapsedMs: run.elapsedMs };
}

export async function openingSession(target, discoveryId, profile, recordingSession = false, video = false) {
  const windows = lookup(target).kind === 'windows';
  const execution = windows && recordingSession ? 'supervised' : 'unattended';
  if (!windows || profile || !discoveryId)
    return session(target, execution, false, profile,false,{},false,video);
  requireValid(
    typeof discoveryId === 'string' && /^[a-f0-9-]{36}$/.test(discoveryId) && !discovering.has(discoveryId),
    'Invalid discovery ID.',
  );
  const run = { target };
  discovering.set(discoveryId, run);
  let driver;
  try {
    driver = await session(target, execution, false, undefined, false, {}, true, video);
    const until = Date.now() + 65000;
    while (!run.stop && Date.now() < until) {
      const choice = run.choice;
      delete run.choice;
      const status = await driver.discover(choice);
      if (run.stop) break;
      run.choices = status.choices?.map(({ number, active }) => ({ number, active }));
      run.backend = status.backend;
      run.candidates = status.candidates;
      run.elapsedMs = status.elapsedMs;
      if (status.pending === false) return driver;
      requireValid(status.pending === true, 'Update the Windows runner before inspection.');
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    throw Error(run.stop ? 'Windows discovery stopped.' : 'Windows discovery timed out.');
  } catch (error) {
    if (driver) {
      const result = await driver.close();
      if (result?.cleanup === 'closed') error.message += ' Disposable instance closed.';
    }
    throw error;
  } finally {
    discovering.delete(discoveryId);
  }
}

export async function record(action, input, actor) {
  requireValid(!busy, 'Wait for the current step.', 409);
  busy = true;
  try {
    if (action === 'start') {
      requireValid(!recording, 'Finish the active recording first.', 409);
      const profiles = selectedProfiles(input.target, input.profiles);
      requireValid(profiles.length <= 1, 'Record with one identity at a time.');
      const learn = input.learnPath === true;
      requireValid(
        !learn || (!profiles.length && input.sandbox === true),
        'Learning requires a disposable guest session.',
      );
      const video=videoPolicy(input.video,profiles);
      const driver = await openingSession(input.target, input.discoveryId, profiles[0], true,!!video);
      recording = {
        driver,
        video,issue:"",status:"unfinished",
        learningRequested: learn,
        map: learn ? sessionMap(lookup(input.target).kind) : null,
        profile: profiles[0],
        target: input.target,
        id: randomUUID(),
        steps: [],
      };
    } else requireValid(recording && input.id === recording.id, 'Recording expired. Start again.', 409);
    if (action === 'cancelQuestion') {
      const pending = recording.task?.pending || recording.task?.question || recording.route?.question;
      requireValid(pending && input.questionId === pending.id, 'Question already closed.', 409);
      recording.route = recording.task = null;
      return { cancelled: true };
    }
    if (action !== 'navigate' || !input.explore) recording.route = null;
    if (action !== 'navigate' || !input.task) recording.task = null;
    clearTimeout(timer);
    const { driver, target, id, steps } = recording;
    if (recording.pendingOutcome)
      requireValid(['windows', 'selectWindow', 'stop'].includes(action),
        'Outcome unknown. Choose a window for read-only verification or stop.');
    if (action === 'windows') {
      requireValid(lookup(target).kind === 'windows' && driver.windows, 'Open a supervised Windows session first.');
      recording.paused = true;
      recording.map = recording.preview = recording.windowChoices = null;
      recording.text = '';
      const choices = await driver.windows();
      requireValid(Array.isArray(choices) && choices.length > 0 && choices.length <= 12 &&
        choices.every(c => Number.isSafeInteger(c?.number) && c.number > 0 && typeof c.active === 'boolean'),
        'Update the Windows runner for window selection.');
      recording.windowChoices = choices.map(({ number, active }) => ({ number, active }));
      return { id, steps, paused: true, controls: [], image: null, choices: recording.windowChoices,
        readOnly: !!recording.pendingOutcome,
        text: 'Focus the intended application window on the test desktop, then choose its number. No action will be repeated.' };
    }
    if (action === 'selectWindow') {
      const paused = await selectRecordingWindow(recording, input.choice);
      if (paused) return paused;
    }
    if (recording.paused && action !== 'stop' && action !== 'selectWindow' && !(action === 'step' && input.step === 'snapshot'))
      throw Error('Focus the approved window and use Refresh controls before another action.');
    if (action === 'lookup') {
      requireValid(lookup(target).kind === 'windows' && driver.lookup && typeof input.name === 'string' &&
        input.name.trim() && input.name.length <= 240 && !/[\0\r\n|]/.test(input.name),
        'Enter an exact Windows control name or @id.');
      const detail = await driver.lookup(input.name.trim());
      requireValid(typeof detail?.controlType === 'string' && typeof detail.enabled === 'boolean' &&
        Array.isArray(detail.patterns), 'Update the Windows runner before inspecting controls.');
      return { controlType: detail.controlType, enabled: detail.enabled, patterns: detail.patterns };
    }
    if (action === 'interpret') {
      requireValid(
        input.consent === true &&
          !recording.profile &&
          recording.preview &&
          input.previewId === recording.preview.previewId,
        'Review a current guest preview before sharing.',
      );
      return await interpretScreen({ ...recording.preview, question: input.question });
    }
    if (action === 'stop') {
      const inventory = input.publish === true && recording.map?.result;
      const text = recording.text || '';
      const closed = await end();
      if (inventory?.surface === 'windows')
        requireValid(closed?.cleanup === 'closed', 'Windows cleanup unverified. Inventory discarded.');
      return {
        ...(closed?.video?{video:closed.video}:{}),
        script: steps.join(' | '),
        evidence: lookup(target).kind === 'windows' ? '' : text,
        ...(inventory ? { inventory, target } : {}),
      };
    }
    let guidance, scanTiming, more, taskResult, research, clarification;
    if (action === 'navigate') {
      requireValid(
        recording.map &&
          !recording.profile &&
          input.approved === true &&
          (input.vision !== true || input.consent === true),
        'Approve a guest learning route before navigating.',
      );
      if (input.task) {
        requireValid(
          input.vision === true && input.consent === true && !input.labels?.length && !input.explore,
          'Approve sharing synthetic test screens before running a task.',
        );
        if (!input.continueRoute) recording.task = beginTask({ ...input.task, goal: input.goal });
        requireValid(recording.task && recording.task.goal === input.goal, 'Start a new task.');
      } else if (input.explore === true) {
        requireValid(
          input.vision === true && input.consent === true && !input.labels?.length,
          'Approve image sharing and leave labels empty for goal discovery.',
        );
        if (!input.continueRoute) recording.route = { goal: input.goal, history: [] };
        requireValid(recording.route && recording.route.goal === input.goal, 'Start a new discovery route.');
      } else recording.route = null;
      const plan = recording.task || recording.route;
      const learning = plan && await import('./project-learning.mjs');
      if (plan && !plan.research)
        plan.research = await learning.startLearning(target,recording.task,input.task,steps);
      if (plan) research = { references:plan.research.references, notices:plan.research.notices };
      try {
        const options = {
          driver,
          kind: lookup(target).kind,
          labels: input.labels,
          goal: input.goal,
          vision: input.vision === true,
          observe: recording.map.observe,
          steps,
          interpret: plan?.research.decide || interpretScreen,
        };
        if (recording.task) {
          taskResult = await advanceTask({ ...options, task: recording.task, approval: input.approval, interactive: true, reply: input.reply });
          clarification = taskResult.clarification;
          guidance = taskResult.guidance;
          more = ['running', 'approval', 'clarification'].includes(taskResult.status);
          if (!more) recording.task = null;
        } else if (recording.route) {
          const exploration = await exploreGoal({
            ...options, target, history: recording.route.history, route: recording.route, reply: input.reply,
            approvedNavigation: learning.approvedNavigation,
            notices: research.notices,
          });
          ({ guidance, more, clarification } = exploration);
          if (exploration.pendingShortcut) {
            recording.pendingOutcome = { shortcut: exploration.pendingShortcut, guidance };
            recording.map = null;
          }
          if (!more && !clarification) recording.route = null;
        } else guidance = await navigateRoute(options);
      } catch (e) {
        if (recording.task) {
          recording.pendingOutcome = recording.task.pendingOutcome;
          taskResult = { status: 'blocked', findings: recording.task.findings };
          recording.task = null;
        }
        recording.route = null;
        if (lookup(target).kind === 'windows') recording.map = null;
        guidance = 'Stopped for review. ' + e.message;
      }
      recording.status=taskResult?.status||'unfinished';
      if(taskResult && !more && taskResult.status!=='passed')
        recording.issue+=' '+[taskResult.status,guidance,...taskResult.findings.map(f=>f.status+' '+f.observed)].join(' ');
      if (taskResult && !more && plan.research.save) {
        try {
          taskResult.workflow = await learning.finishLearning(plan.research, plan, {...taskResult,guidance}, steps, actor);
        } catch (error) {
          research.notices.push('Report not saved. Download this run before leaving.');
          console.error('Workflow save failed',error.code || error.name);
        }
      }
    }
    if (recording.pendingOutcome) {
      recording.paused = true;
      recording.preview = recording.map = null;
      recording.text = '';
      let text = 'Activation outcome unknown. Choose window for a read-only check. Do not repeat the action.';
      const pending = recording.pendingOutcome;
      if (pending.shortcut) text = pending.guidance + ' Choose a window for read-only inspection or stop.';
      if (action === 'selectWindow') {
        try {
          const snapshot = await driver.snapshot(true);
          text = pending.shortcut
            ? pending.guidance + ' ' + inspectShortcut(snapshot, pending.shortcut, pending.selection)
            : inspectOutcome(snapshot, pending);
        } catch (error) {
          if (error.authRequired) throw error;
          text = 'Window changed. Choose window again for a read-only check.';
        }
      }
      return { id, steps, paused: true, readOnly: true, controls: [], image: null, text, taskResult, guidance, more: false };
    }
    if (action === 'step' && input.step !== 'snapshot') {
      const step = input.step;
      requireValid(!/^(outcome|choose) /.test(step), 'Add choices and business outcomes in Review.');
      checkStep(step, lookup(target).public);
      requireValid(
        steps.length < 23 || (steps.length === 23 && assertion.test(step)),
        'Finish with an assertion within 24 steps.',
      );
      if (recording.map && lookup(target).kind === 'windows')
        recording.map.verify(await driver.snapshot(true));
      try {
        const result = await driver.step(step);
        if (Number.isSafeInteger(result?.scans) && Number.isSafeInteger(result.scanMs))
          scanTiming = { scans: result.scans, scanMs: result.scanMs };
      } catch (error) {
        if (error.focusRequired && error.stepApplied) steps.push(step);
        throw error;
      }
      steps.push(step);
      recording.status=assertion.test(step)?'passed':'unfinished';
    }
    try {
      const windows = lookup(target).kind === 'windows';
      const snapshot = await driver.snapshot(windows && (action === 'selectWindow' || (action === 'start' && !recording.profile)));
      const { text, controls } = snapshot;
      if (windows && recording.map && action === 'step' && input.step !== 'snapshot') {
        await verifyTransition(driver, snapshot);
      }
      if (!recording.route?.pending?.length) recording.map?.observe(
        snapshot,
        action === 'step' && input.step !== 'snapshot' ? input.step : undefined,
      );
      recording.paused = false;
      recording.windowChoices = null;
      recording.text = text.slice(0, 16000);
      const image =
        recording.profile || (windows && recording.learningRequested)
          ? null
          : await driver
              .screenshot()
              .then((png) => png.toString('base64'))
              .catch(() => null);
      recording.preview = image
        ? { image, controls: screenOf(snapshot, lookup(target).kind).controls, previewId: randomUUID() }
        : null;
      return {
        id,
        steps,
        guidance,
        clarification,
        more,
        taskResult,
        research,
        scanTiming,
        previewId: recording.preview?.previewId,
        text: recording.text,
        controls: controls.slice(0, 200),
        image,
        target,
        backend: snapshot.backend,
        partial: snapshot.partial || snapshot.truncated,
        videoActive:!!recording.video,
        learning: !!recording.map,
        screens: recording.map?.result.screens.length,
      };
    } catch (err) {
      if (!err.focusRequired || action === 'start') await end();
      throw err;
    }
  } catch (error) {
    if (recording?.video && recording.id === input.id && action !== 'stop') {
      recording.issue += ' ' + error.message;
      if (recording.video.mode === 'matching' && action === 'step' && !error.focusRequired) {
        const screen = await recording.driver.snapshot(lookup(recording.target).kind === 'windows').catch(() => null);
        if (keepVideo(recording.video, 'failed', screen?.text || '')) recording.issue += ' ' + recording.video.match;
      }
    }
    if (error.focusRequired && recording && recording.id === input.id && ['step', 'lookup', 'selectWindow'].includes(action)) {
      recording.paused = true;
      recording.map = recording.preview = null;
      recording.text = '';
      return {
        id: recording.id, steps: recording.steps, controls: [], image: null, paused: true, learning: false,
        readOnly: !!recording.pendingOutcome,
        text: (action === 'step' && input.step?.startsWith('shortcut ')
          ? 'Choose a window to inspect the result. The shortcut will not be repeated. '
          : 'Focus the launched window, then use Refresh controls or Choose window. No click will be repeated. ') +
          'Last completed step ' + recording.steps.length + '. This recording will not publish a map. ' + error.message,
      };
    }
    if (!['lookup', 'cancelQuestion'].includes(action) && recording?.map && input.id === recording.id && lookup(recording.target).kind === 'windows') {
      recording.map = null;
      error.message += ' Learning stopped. This session will not publish a map.';
    }
    if (error.authRequired && recording) await end();
    throw error;
  } finally {
    busy = false;
    if (recording) {
      clearTimeout(timer);
      timer = setTimeout(() => end().catch(console.error), 300000);
    }
  }
}
