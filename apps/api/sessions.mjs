import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { loadCatalog, validUrl } from '../runner/catalog.mjs';
import { checkStep, assertion } from '../runner/steps.mjs';
import { requireValid } from './http.mjs';

const env = process.env;
export const demo = `http://127.0.0.1:${env.APP_PORT || 4173}/`;
const urls = [...new Set([demo, ...(env.PACK_TARGETS || '').split(',').filter(Boolean).map(validUrl)])];
const registry = [
  ...urls.map((path) => ({
    kind: 'web',
    path,
    public: { target: path, kind: 'web', runner: 'Local', label: path, remote: false, templates: [] },
  })),
  ...loadCatalog(),
];
export const apps = registry.map((app) => app.public);
export const targets = apps.map((app) => app.target);
export function lookup(target) {
  const app = registry.find((a) => a.public.target === target);
  requireValid(app, 'Select an approved target.');
  return app;
}
async function remote(app, options) {
  const request = async (payload) => {
    const response = await fetch(new URL('/session', app.endpoint), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + env[app.tokenEnv] },
      body: JSON.stringify(payload),
    }).catch(() => {
      throw Error('Runner unavailable. Check the tunnel and runner service.');
    });
    const result = await response.json();
    requireValid(response.ok, result.error || 'Runner command failed.', response.status);
    return result;
  };
  const { id } = await request({ op: 'open', id: app.id, kind: app.kind, ...options });
  return {
    step: (step) => request({ op: 'step', id, step }),
    snapshot: () => request({ op: 'snapshot', id }),
    checkLayout: () => request({ op: 'checkLayout', id }),
    screenshot: async () => Buffer.from((await request({ op: 'screenshot', id })).image, 'base64'),
    close: () => request({ op: 'close', id }),
  };
}

let active = false;
export async function session(target, execution = 'unattended', mobile = false) {
  const app = lookup(target);
  requireValid(!active, 'Runner busy. Finish the current session first.', 409);
  active = true;
  try {
    const options = { execution, mobile };
    const driver = app.public.remote
      ? await remote(app, options)
      : await (await import('../runner/engine.mjs')).openSession(app, options);
    let closed = false;
    return {
      ...driver,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await driver.close();
        } finally {
          active = false;
        }
      },
    };
  } catch (e) {
    active = false;
    throw e;
  }
}

export async function evidence(driver) {
  const file = randomUUID() + '.png';
  const png = await driver.screenshot();
  await mkdir('data/evidence', { recursive: true, mode: 0o700 });
  await writeFile('data/evidence/' + file, png, { mode: 0o600 });
  return [{ name: 'Failure screenshot', contentType: 'image/png', path: '/api/evidence/' + file }];
}

let approval;
export function pending() {
  return approval?.info || null;
}
export function supervise({ token, approve }) {
  requireValid(
    approval && token === approval.info.token && typeof approve === 'boolean',
    'This step is no longer waiting.',
    409,
  );
  approval.finish(approve);
  return { ok: true };
}
export function confirmStep(campaign, step, lane) {
  return new Promise((resolve, reject) => {
    const finish = (ok) => {
      clearTimeout(timer);
      approval = null;
      if (ok) resolve();
      else reject(Object.assign(Error('Supervised run stopped or timed out.'), { stopped: true }));
    };
    const timer = setTimeout(() => finish(false), 300000);
    approval = { info: { campaign, step, lane, token: randomUUID() }, finish };
  });
}
let recording,
  timer,
  busy = false;
export function isRecording() {
  return Boolean(recording || busy);
}
async function end() {
  clearTimeout(timer);
  const current = recording;
  recording = null;
  await current?.driver.close();
}
export async function record(action, input) {
  requireValid(!busy, 'Wait for the current step.', 409);
  busy = true;
  try {
    if (action === 'start') {
      requireValid(!recording, 'Finish the active recording first.', 409);
      const driver = await session(input.target, 'unattended');
      recording = { driver, target: input.target, id: randomUUID(), steps: [] };
    } else requireValid(recording && input.id === recording.id, 'Recording expired. Start again.', 409);
    clearTimeout(timer);
    const { driver, target, id, steps } = recording;
    if (action === 'stop') {
      const text = recording.text || '';
      await end();
      return { script: steps.join(' | '), evidence: text };
    }
    if (action === 'step' && input.step !== 'snapshot') {
      const step = input.step;
      checkStep(step, lookup(target).public);
      requireValid(
        steps.length < 7 || (steps.length === 7 && assertion.test(step)),
        'Finish with an assertion within eight steps.',
      );
      await driver.step(step);
      steps.push(step);
    }
    try {
      const { text, controls } = await driver.snapshot();
      recording.text = text.slice(0, 16000);
      const image = await driver
        .screenshot()
        .then((png) => png.toString('base64'))
        .catch(() => null);
      return { id, steps, text: recording.text, controls: controls.slice(0, 100), image };
    } catch (err) {
      await end();
      throw err;
    }
  } finally {
    busy = false;
    if (recording) {
      clearTimeout(timer);
      timer = setTimeout(() => end().catch(console.error), 300000);
    }
  }
}
