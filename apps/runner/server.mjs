import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { loadCatalog } from './catalog.mjs';
import { openSession } from './engine.mjs';
import { AuthenticationRequired, forgetProfile } from './auth.mjs';
import { checkStep } from './steps.mjs';
import { requireValid } from '../api/http.mjs';

const token = process.env.PACK_RUNNER_TOKEN;
requireValid(token?.length >= 24, 'Set PACK_RUNNER_TOKEN (at least 24 characters).');
const auth = Buffer.from('Bearer ' + token);
const apps = loadCatalog().filter((app) => !app.public.remote);
requireValid(apps.length, 'Configure local targets on this runner.');
let lease,
  busy = false,
  timer;
async function close() {
  clearTimeout(timer);
  const old = lease;
  lease = null;
  await old?.session.close();
}
async function dispatch({ op, id, kind, mobile, execution, step, profile, profileMethod, verify, mfa }) {
  if (op === 'forget') {
    requireValid(!lease, 'Runner is busy.', 409);
    const app = apps.find((entry) => entry.id === id && entry.kind === kind);
    requireValid(app, 'Application not configured on this runner.');
    await forgetProfile(app, profile, mfa === true);
    return {};
  }
  if (op === 'open') {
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
    const session = await openSession(app, {
      execution,
      mobile: mobile === true,
      profile,
      verify: verify === true,
      mfa: mfa === true,
      onChallenge: (kind) => (challenge = kind),
    });
    lease = { session, id: randomUUID(), app };
    return { id: lease.id, challenge };
  }
  requireValid(lease && lease.id === id, 'Session expired.', 409);
  const { session, app } = lease;
  switch (op) {
    case 'snapshot':
      return session.snapshot();
    case 'step':
      checkStep(step, app.public);
      await session.step(step);
      return {};
    case 'checkLayout':
      await session.checkLayout?.();
      return {};
    case 'screenshot':
      return { image: (await session.screenshot()).toString('base64') };
    case 'close':
      await close();
      return {};
    default:
      requireValid(false, 'Unknown runner command.');
  }
}
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const received = Buffer.from(req.headers.authorization || '');
    requireValid(
      !req.headers.origin && received.length === auth.length && timingSafeEqual(received, auth),
      'Unauthorized.',
      401,
    );
    requireValid(req.method === 'POST' && req.url === '/session', 'Unknown route.', 404);
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      requireValid(body.length < 4096, 'Request too large.', 413);
    }
    const input = JSON.parse(body);
    requireValid(!busy, 'Runner is busy.', 409);
    busy = true;
    clearTimeout(timer);
    try {
      res.end(JSON.stringify(await dispatch(input)));
    } finally {
      busy = false;
      if (lease)
        timer = setTimeout(async () => {
          busy = true;
          try {
            await close();
          } finally {
            busy = false;
          }
        }, 360000);
    }
  } catch (err) {
    res.statusCode = err.status || 400;
    res.end(
      JSON.stringify({
        error: err.authRequired ? 'Authentication is required or has expired.' : err.message,
        authRequired: err.authRequired === true,
        challenge: err.challenge,
      }),
    );
  }
});
server.listen(Number(process.env.PACK_RUNNER_PORT || 4180), '127.0.0.1', () => {
  console.log('QA Buddy runner on loopback port', server.address().port, '·', apps.length, 'targets');
});
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, async () => {
    server.close();
    try {
      await close();
    } finally {
      process.exit();
    }
  });
