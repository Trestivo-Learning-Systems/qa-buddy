import { createHash } from 'node:crypto';
import { db, transaction } from './db.mjs';
import { requireValid } from './http.mjs';
import {
  apps,
  targets,
  registerSite,
  lookup,
  selectedProfiles,
  authenticate,
  isRecording,
} from './sessions.mjs';

import { setPersistence, updateProfile } from './mfa.mjs';
import { validUrl } from '../runner/catalog.mjs';

function https(value, origin = false) {
  try {
    const url = new URL(validUrl(value));
    if (url.protocol === 'https:' && (!origin || url.pathname === '/')) return origin ? url.origin : url.href;
  } catch {}
  requireValid(
    false,
    'Use an HTTPS ' + (origin ? 'origin without a path' : 'URL') + ' without credentials, query or fragment.',
  );
}
async function addSite({ id, label, path, allowedLoginOrigins = [] }) {
  requireValid(
    typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(id) && !targets.includes('app:' + id),
    'Choose a unique site ID using letters, numbers, dots, dashes or underscores.',
  );
  requireValid(typeof label === 'string' && label.trim() && label.length <= 120, 'Give this site a name.');
  requireValid(
    Array.isArray(allowedLoginOrigins) && allowedLoginOrigins.length <= 20,
    'Provide up to 20 exact sign-in origins.',
  );
  const origins = [...new Set(allowedLoginOrigins.map((v) => https(v, true)))];
  const { rows } = await db.query(
    'INSERT INTO web_sites(id,label,url,login_origins) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *',
    [id, label.trim(), https(path), JSON.stringify(origins)],
  );
  requireValid(rows.length, 'This site ID or URL is already registered.', 409);
  return { ok: true, target: registerSite(rows[0]) };
}

async function saveFactor(app, profile, challenge, client = db) {
  await client.query(
    'INSERT INTO auth_factors(binding,profile,challenge) VALUES($1,$2,$3) ON CONFLICT(binding,profile) DO UPDATE SET challenge=excluded.challenge',
    [binding(app), profile, challenge],
  );
}
setPersistence(saveFactor);
const locked = new WeakSet();
function binding(app) {
  return createHash('sha256')
    .update(JSON.stringify([app.id, app.path ?? app.endpoint]))
    .digest('hex');
}
function eligible(app) {
  if (!app.id || app.kind !== 'web' || app.public.remote) return false;
  const url = new URL(app.path);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
function attach(app, profile) {
  (app.profiles ??= []).push({
    ...profile,
    method: 'interactive',
    allowedLoginOrigins: app.allowedLoginOrigins || [],
  });
  (app.public.profiles ??= []).push({ id: profile.id, label: profile.label, method: 'interactive' });
}
export async function restoreProfiles() {
  for (const site of (await db.query('SELECT * FROM web_sites ORDER BY label')).rows) registerSite(site);
  const factors = (await db.query('SELECT * FROM auth_factors')).rows;
  const rows = (await db.query('SELECT binding,id,label,marker FROM auth_profiles ORDER BY id')).rows;
  for (const info of apps) {
    const app = lookup(info.target);
    for (const p of info.profiles || [])
      if (p.mfa) {
        locked.add(p);
        p.mfaLocked = true;
      }
    for (const row of factors.filter((r) => r.binding === binding(app)))
      updateProfile(app, row.profile, true, row.challenge);
    if (!eligible(app)) continue;
    info.canCreateProfile = true;
    for (const row of rows.filter((r) => r.binding === binding(app))) {
      requireValid(
        !app.profiles?.some((p) => p.id === row.id),
        'A catalog profile conflicts with a dashboard identity on ' + app.id + '. Rename the catalog entry.',
      );
      attach(app, { id: row.id, label: row.label, verifyText: row.marker });
      const factor = factors.find((f) => f.binding === binding(app) && f.profile === row.id);
      if (factor) updateProfile(app, row.id, true, factor.challenge);
    }
  }
}

export async function profileAction(action, input) {
  if (action === 'site') return addSite(input);
  const { target, profile: id } = input;
  const app = lookup(target);
  if (action === 'create') {
    requireValid(eligible(app), 'Choose a local HTTPS or loopback web application in the catalog.');
    const { label, verifyText } = input;
    requireValid(
      typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(id),
      'Choose a short ID using letters, numbers, dots, dashes or underscores.',
    );
    requireValid(
      [label, verifyText].every((s) => typeof s === 'string' && s.trim() && s.length <= 120),
      'Enter a display label and an exact signed-in text marker.',
    );
    requireValid(
      !app.profiles?.some((p) => p.id === id),
      'This application already has that profile ID.',
      409,
    );
    requireValid(input.mfa === undefined || typeof input.mfa === 'boolean', 'Invalid 2FA setting.');
    await transaction(async (client) => {
      const { rowCount } = await client.query(
        'INSERT INTO auth_profiles(binding,id,label,marker) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [binding(app), id, label.trim(), verifyText.trim()],
      );
      requireValid(rowCount, 'This profile ID is already in use.', 409);
      if (input.mfa) await saveFactor(app, id, 'unknown', client);
    });
    attach(app, { id, label: label.trim(), verifyText: verifyText.trim() });
    if (input.mfa) updateProfile(app, id, true, 'unknown');
    return { ok: true };
  }
  selectedProfiles(target, [id]);
  if (action === 'mfa') {
    const info = app.public.profiles.find((p) => p.id === id);
    requireValid(!isRecording(), 'End the active session before changing 2FA.', 409);
    requireValid(
      typeof input.mfa === 'boolean' && ['interactive', 'password'].includes(info.method),
      'Choose a browser sign-in profile.',
    );
    requireValid(input.mfa || !locked.has(info), 'This requirement is set in the runner catalog.');
    if (input.mfa) await saveFactor(app, id, info.challenge || 'unknown');
    else await db.query('DELETE FROM auth_factors WHERE binding=$1 AND profile=$2', [binding(app), id]);
    updateProfile(app, id, input.mfa, info.challenge);
    return { ok: true };
  }
  let success = false;
  try {
    const result = await authenticate(action, input);
    success = true;
    return result;
  } finally {
    await db.query('INSERT INTO auth_events(target,profile,action,success) VALUES($1,$2,$3,$4)', [
      target,
      id,
      action,
      success,
    ]);
  }
}
