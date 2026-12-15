import { createHash } from 'node:crypto';
import { db } from './db.mjs';
import { requireValid } from './http.mjs';
import { apps, lookup, selectedProfiles, authenticate } from './sessions.mjs';

function binding(app) {
  return createHash('sha256')
    .update(JSON.stringify([app.id, app.path]))
    .digest('hex');
}
function eligible(app) {
  if (!app.id || app.kind !== 'web' || app.public.remote) return false;
  const url = new URL(app.path);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
function attach(app, profile) {
  (app.profiles ??= []).push({ ...profile, method: 'interactive' });
  (app.public.profiles ??= []).push({ id: profile.id, label: profile.label, method: 'interactive' });
}
export async function restoreProfiles() {
  const rows = (await db.query('SELECT binding,id,label,marker FROM auth_profiles ORDER BY id')).rows;
  for (const info of apps) {
    const app = lookup(info.target);
    if (!eligible(app)) continue;
    info.canCreateProfile = true;
    for (const row of rows.filter((r) => r.binding === binding(app))) {
      requireValid(
        !app.profiles?.some((p) => p.id === row.id),
        'A catalog profile conflicts with a dashboard identity on ' + app.id + '. Rename the catalog entry.',
      );
      attach(app, { id: row.id, label: row.label, verifyText: row.marker });
    }
  }
}

export async function profileAction(action, input) {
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
    const { rowCount } = await db.query(
      'INSERT INTO auth_profiles(binding,id,label,marker) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [binding(app), id, label.trim(), verifyText.trim()],
    );
    requireValid(rowCount, 'This profile ID is already in use.', 409);
    attach(app, { id, label: label.trim(), verifyText: verifyText.trim() });
    return { ok: true };
  }
  selectedProfiles(target, [id]);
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
