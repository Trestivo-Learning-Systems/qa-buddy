import { connectRunner } from './outbound.mjs';
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { loadCatalog } from './catalog.mjs';
import { openSession, runnerReadiness } from './engine.mjs';
import { AuthenticationRequired, forgetProfile, windowsIdentityMessage, windowsDestinationMessage, shortcutEvidence } from './auth.mjs';
import { checkStep, openRunnerExit, runRunnerStep } from './steps.mjs';
import { requireValid } from '../api/http.mjs';

const token = process.env.PACK_RUNNER_TOKEN;
requireValid(token?.length >= 24, 'Set PACK_RUNNER_TOKEN (at least 24 characters).');
const auth = Buffer.from('Bearer ' + token);
const pairCode = process.env.PACK_RUNNER_PAIR_CODE;
const pairAuth = pairCode && /^[A-F0-9]{32}$/.test(pairCode) ? Buffer.from(pairCode) : null;
const pairStarted = Date.now();
const requestedPairExpiry = Number(process.env.PACK_RUNNER_PAIR_EXPIRES_AT);
// A portable runner can pair without a separate clock value. Never grant more than ten minutes.
const pairExpires = Number.isFinite(requestedPairExpiry)
  ? Math.min(requestedPairExpiry, pairStarted + 600000)
  : pairStarted + 600000;
let paired = false;
const apps = loadCatalog().filter((app) => !app.public.remote);
requireValid(apps.length, 'Configure local targets on this runner.');
let lease,
  busy = false,
  timer;
async function close(keep) {
  clearTimeout(timer);
  const old = lease;
  lease = null;
  return old?.session.close(keep);
}
async function dispatch({
  op,
  id,
  kind,
  mobile,
  execution,
  step,
  navigationStamp, shortcutStamp, binding, destinationInput, panel, taskStamp, receipt,
  profile,
  profileMethod,
  exitStep,
  verify,
  mfa,
  discovery,
  choice,
  video,
  keep,
}, response) {
  if (op === 'forget') {
    requireValid(!lease, 'Runner is busy.', 409);
    const app = apps.find((entry) => entry.id === id && entry.kind === kind);
    requireValid(app, 'Application not configured on this runner.');
    await forgetProfile(app, profile, mfa === true);
    return {};
  }
  if (op === 'open' || op === 'openExit') {
    // Polling jobs have no live client connection to revoke a pending exit.
    if (op === 'openExit') requireValid(response && !response.destroyed,
      'Reviewed exit requires a connected direct runner.', 409);
    if (op === 'openExit') requireValid(typeof exitStep === 'string' && exitStep, 'Missing reviewed exit.');
    requireValid(!lease, 'Runner is busy.', 409);
    const app = apps.find((a) => a.id === id && a.kind === kind);
    requireValid(app, 'Application not configured on this runner.');
    requireValid(['unattended', 'visible', 'supervised'].includes(execution), 'Unsupported execution mode.');
    if (profile !== undefined)
      requireValid(
        app.profiles?.some((p) => p.id === profile && p.method === profileMethod),
        'Profile configuration differs on this runner.',
      );
    const identity = app.profiles?.find((p) => p.id === profile);
    if (identity?.mfa && !mfa && !verify)
      throw new AuthenticationRequired('Second factor required.', identity.challenge || 'unknown');
    let challenge = identity?.mfa ? identity.challenge || 'unknown' : undefined;
    const open = signal => openSession(app, {
      signal,
      exitStep: op === 'openExit' ? exitStep : undefined,
      execution,
      mobile: mobile === true,
      video:video===true,
      discovery: discovery === true,
      profile,
      verify: verify === true,
      mfa: mfa === true,
      onChallenge: (kind) => (challenge = kind),
    });
    const publish = session => {
      lease = { session, id: randomUUID(), app, authenticated: profile !== undefined };
      return { id: lease.id, challenge, video: video === true, backend: app.public.backend };
    };
    return op === 'openExit' ? openRunnerExit(response, open, publish) : publish(await open());
  }
  requireValid(lease && lease.id === id, 'Session expired.', 409);
  const { session, app } = lease;
  switch (op) {
    case 'discover':
      requireValid(
        session.discover && (choice == null || Number.isInteger(choice)),
        'Restart with a current Windows runner.',
      );
      return session.discover(choice);
    case 'windows':
      requireValid(session.windows, 'Open a supervised Windows session first.');
      return { choices: await session.windows() };
    case 'selectWindow':
      requireValid(session.selectWindow && Number.isSafeInteger(choice), 'Choose an offered application window.');
      return { ...await session.selectWindow(choice), selected: true };
    case 'inspect':
      requireValid(app.kind === 'windows', 'Unsupported native probe.');
      return session.snapshot(true);
    case 'lookup':
      requireValid(app.kind === 'windows' && session.lookup && typeof step === 'string' &&
        step.trim() && step.length <= 240 && !/[\0\r\n|]/.test(step), 'Enter an exact Windows control name or @id.');
      requireValid(panel === undefined || (typeof panel === 'string' && /^@id:[\w.-]{1,80}$/.test(panel) &&
        /^@id:[\w.-]{1,80}$/.test(step) && panel !== step), 'Invalid destination panel.');
      return session.lookup(step.trim(), panel);
    case 'snapshot':
      return session.snapshot();
    case 'exploreShortcut':
      requireValid(!lease.authenticated && app.kind === 'windows' && typeof step === 'string' && step.startsWith('shortcut ') &&
        typeof shortcutStamp === 'string' && /^[a-f0-9]{64}$/i.test(shortcutStamp) &&
        typeof binding === 'string' && binding.length <= 180 &&
        (destinationInput === undefined || (typeof destinationInput === 'string' && /^@id:[\w.-]{1,80}$/.test(destinationInput))), 'Invalid shortcut proof.');
      checkStep(step, app.public);
      return session.step(step, { shortcutStamp, binding, destinationInput });
    case 'taskStep':
      requireValid(app.kind === 'windows' && typeof step === 'string' && /^(fill|click) /.test(step) &&
        typeof taskStamp === 'string' && /^[a-f0-9]{64}$/i.test(taskStamp) &&
        typeof receipt === 'string' && /^[a-f0-9-]{36}$/i.test(receipt), 'Invalid Windows task proof.');
      checkStep(step, app.public);
      await session.step(step, { taskStamp, receipt });
      return {};
    case 'navigate':
      requireValid(app.kind === 'windows' && typeof step === 'string' && step.startsWith('click ') &&
        typeof navigationStamp === 'string' && /^[a-f0-9]{64}$/i.test(navigationStamp), 'Invalid navigation proof.');
      checkStep(step, app.public);
      await session.step(step, { navigationStamp });
      return {};
    case 'step': {
      checkStep(step, app.public);
      const result = await runRunnerStep(session, step, response);
      if (result?.exited === true) return { exited: true };
      if (app.kind === 'windows' && Number.isSafeInteger(result?.scans) && Number.isSafeInteger(result.scanMs))
        return { scans: result.scans, scanMs: result.scanMs };
      return {};
    }
    case 'checkLayout':
      await session.checkLayout?.();
      return {};
    case 'screenshot':
      return { image: (await session.screenshot()).toString('base64') };
    case 'close':
      return (await close(keep!==false)) || {};
    default:
      requireValid(false, 'Unknown runner command.');
  }
}
async function execute({ path, id, input }, response) {
  try {
    if (path === '/status') {
      const selected = apps.find((app) => app.id === id);
      const issues = selected ? await runnerReadiness(selected) : [];
      return {
        status: 200,
        data: {
          ok: true,
          busy: busy || !!lease,
          issues,
          targets: apps.map((app) => ({
            id: app.id,
            kind: app.kind,
            backend: app.public.backend,
            templates: app.public.templates,
            profiles: app.public.profiles,
          })),
        },
      };
    }
    requireValid(path === '/session', 'Unknown route.', 404);
    requireValid(JSON.stringify(input).length < 4096, 'Request too large.', 413);
    requireValid(!busy, 'Runner is busy.', 409);
    busy = true;
    clearTimeout(timer);
    try {
      return { status: 200, data: await dispatch(input, response) };
    } finally {
      busy = false;
      if (lease)
        timer = setTimeout(async () => {
          busy = true;
          try {
            await close().catch(() => {});
          } finally {
            busy = false;
          }
        }, 360000);
    }
  } catch (err) {
    return {
      status: err.status || 400,
      data: {
        error: err.authRequired ? 'Authentication is required or has expired.' : err.message,
        authRequired: err.authRequired === true,
        exitCleanupConfirmed: err.exitCleanupConfirmed,
        exitAssertionRan: err.exitAssertionRan,
        identityReason: windowsIdentityMessage(err.identityReason) ? err.identityReason : undefined,
        shortcutEvidence: shortcutEvidence(err.shortcutEvidence),
        destinationStatus: windowsDestinationMessage(err.destinationStatus) ? err.destinationStatus : undefined,
        focusRequired: err.focusRequired === true,
        stepApplied: err.stepApplied === true,
        challenge: err.challenge,
      },
    };
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST' && req.url === '/pair') {
      const received = Buffer.from(req.headers['x-qa-pair-code'] || '');
      const app = apps.find(
        (entry) => entry.id === req.headers['x-qa-app-id'] && entry.kind === req.headers['x-qa-app-kind'],
      );
      requireValid(
        !req.headers.origin &&
          !paired &&
          !busy &&
          !lease &&
          pairAuth &&
          pairExpires > Date.now() &&
          received.length === pairAuth.length &&
          timingSafeEqual(received, pairAuth) &&
          app,
        'Pairing code, expiry or application rejected.',
        401,
      );
      paired = true;
      process.emit('qa-runner-paired');
      return res.end(JSON.stringify({ ok: true, runner: 'QA Buddy runner', token }));
    }
    const received = Buffer.from(req.headers.authorization || '');
    requireValid(
      !req.headers.origin && received.length === auth.length && timingSafeEqual(received, auth),
      'Unauthorized.',
      401,
    );
    requireValid(req.method === 'POST' && ['/status', '/session'].includes(req.url), 'Unknown route.', 404);
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      requireValid(body.length < 4096, 'Request too large.', 413);
    }
    const result = await execute({
      path: req.url,
      id: req.headers['x-qa-app-id'],
      input: req.url === '/session' ? JSON.parse(body) : undefined,
    }, res);
    res.statusCode = result.status;
    res.end(JSON.stringify(result.data));
  } catch (err) {
    res.statusCode = err.status || 400;
    res.end(JSON.stringify({ error: err.message }));
  }
});
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, async () => {
    if (server.listening) server.close();
    try {
      await close();
    } finally {
      process.exit();
    }
  });

if (process.env.PACK_RUNNER_SERVER) {
  requireValid(apps.length === 1, 'Configure exactly one approved application per outbound runner.');
  try {
    await connectRunner(process.env, apps[0], execute);
  } finally {
    await close();
  }
} else {
  server.listen(Number(process.env.PACK_RUNNER_PORT || 4180), '127.0.0.1', () => {
    console.log('QA Buddy runner on loopback port', server.address().port, '·', apps.length, 'targets');
  });
}
