import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { requireValid } from '../api/http.mjs';

const env = process.env;
const file = env.PACK_APPS_FILE || 'data/apps.json';
const ids = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
export function validUrl(value) {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Use HTTP(S) URLs without credentials, queries or fragments');
  return url.href;
}

const safeOrigin = (url) =>
  url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const secretRef = (value) =>
  typeof value === 'string' && /^PACK_AUTH_[A-Z0-9_]+$/.test(value) && value !== 'PACK_AUTH_STATE_KEY';

export function publicProfiles({ profiles = [], kind, path, id }, remote) {
  requireValid(Array.isArray(profiles), 'Profiles must be an array for ' + id);
  const seen = new Set();
  return profiles.map((p) => {
    requireValid(
      p &&
        typeof p.id === 'string' &&
        ids.test(p.id) &&
        !seen.has(p.id) &&
        nonempty(p.label || p.id) &&
        (kind === 'web'
          ? ['password', 'interactive', 'bearer', 'certificate'].includes(p.method)
          : p.method === 'existing'),
      'Use unique profile IDs and supported methods for ' + id,
    );
    seen.add(p.id);
    const info = { id: p.id, label: p.label || p.id, method: p.method };
    if (p.mfa !== undefined) info.mfa = p.mfa;
    requireValid(
      !(p.mfa || p.challenge) || ['interactive', 'password'].includes(p.method),
      'Second factors require interactive or password sign-in.',
    );
    requireValid(!p.challenge || p.mfa === true, 'Set mfa to true when declaring a challenge.');
    if (p.challenge) info.challenge = p.challenge;
    const fields = {
      password: ['usernameLabel', 'passwordLabel', 'submitLabel', 'usernameEnv', 'passwordEnv'],
      bearer: ['tokenEnv'],
      certificate: ['certEnv', 'keyEnv', 'passphraseEnv'],
      interactive: ['allowedLoginOrigins'],
      existing: kind === 'windows' ? ['exitControls'] : [],
    }[p.method];
    const allowed = remote
      ? Object.keys(info)
      : [...Object.keys(info), 'verifyText', 'expiredText', 'mfa', 'challenge', ...fields];
    requireValid(
      Object.keys(p).every((k) => allowed.includes(k)),
      'Unknown profile fields. Keep secrets on the runner and use environment references.',
    );
    requireValid(p.mfa === undefined || typeof p.mfa === 'boolean', 'Set mfa to true or false for ' + p.id);
    requireValid(
      p.challenge === undefined || ['code', 'push', 'key', 'unknown'].includes(p.challenge),
      'Use code, push, key or unknown for challenge on ' + p.id,
    );
    if (remote) return info;
    requireValid(
      nonempty(p.verifyText) && (p.expiredText === undefined || nonempty(p.expiredText)),
      'Set a visible identity marker in verifyText for ' + p.id,
    );
    if (kind === 'web')
      requireValid(safeOrigin(new URL(validUrl(path))), 'Authenticated targets require HTTPS or loopback.');
    for (const key of fields) {
      if (key === 'exitControls') {
        const controls = p.exitControls === undefined ? [] : p.exitControls;
        requireValid(Array.isArray(controls) && controls.length <= 64 &&
          controls.every(c => c && typeof c.id === 'string' && ids.test(c.id) &&
            ['Text', 'Button', 'Group'].includes(c.role) && nonempty(c.name) && c.name === c.name.trim() &&
            c.name !== p.verifyText.trim() && Object.keys(c).length === 3) &&
          new Set(controls.map(c => c.id)).size === controls.length,
          'Review unique Windows exit controls by AutomationId, role and exact visible name.');
      } else if (key === 'allowedLoginOrigins') {
        requireValid(
          Array.isArray(p[key] ?? []) &&
            (p[key] ?? []).every((value) => {
              const url = new URL(validUrl(value));
              return url.pathname === '/' && safeOrigin(url);
            }),
          'Use exact HTTPS or loopback origins for interactive sign-in.',
        );
      } else if (key !== 'passphraseEnv' || p[key] !== undefined) {
        requireValid(
          key.endsWith('Env') ? secretRef(p[key]) : nonempty(p[key]),
          'Configure ' + key + ' for ' + p.id + '. Secret references must start with PACK_AUTH_.',
        );
      }
    }
    return info;
  });
}

export function loadCatalog(path = file) {
  if (!existsSync(path) && !env.PACK_APPS_FILE && path === file) return [];
  const input = JSON.parse(readFileSync(path, 'utf8'));
  requireValid(Array.isArray(input), 'App configuration must be an array.');
  const seen = new Set();
  return input.map((app) => {
    const { id, kind, runner = 'Local', label = id, templates = {}, args = [] } = app;
    requireValid(typeof id === 'string' && ids.test(id) && !seen.has(id), 'Use unique application IDs.');
    seen.add(id);
    requireValid(
      ['web', 'macos', 'windows', 'electron'].includes(kind) &&
        typeof runner === 'string' &&
        typeof label === 'string',
      'Invalid application type, runner or label for ' + id,
    );
    const remote = Boolean(app.endpoint);
    requireValid(
      app.backend === undefined || (kind === 'windows' && !remote && ['uia2', 'uia3'].includes(app.backend)),
      'Choose uia2 or uia3 on the Windows runner.',
    );
    if (remote) {
      const endpoint = new URL(validUrl(app.endpoint));
      requireValid(
        endpoint.hostname === '127.0.0.1' &&
          endpoint.pathname === '/' &&
          endpoint.protocol === 'http:' &&
          endpoint.port &&
          typeof app.tokenEnv === 'string' &&
          app.tokenEnv.startsWith('PACK_RUNNER_') &&
          env[app.tokenEnv]?.length >= 24,
        'Use a loopback tunnel and a PACK_RUNNER_* token of at least 24 characters for ' + id,
      );
      requireValid(
        (Array.isArray(templates) && templates.every((name) => ids.test(name))) || !app.templates,
        'List remote template names.',
      );
    } else {
      requireValid(
        typeof app.path === 'string' &&
          (kind === 'web' || isAbsolute(app.path)) &&
          (!app.agent || isAbsolute(app.agent)) &&
          Array.isArray(args) &&
          args.every((x) => typeof x === 'string'),
        'Configure an absolute app and agent path for ' + id,
      );
      requireValid(
        !Array.isArray(templates) &&
          typeof templates === 'object' &&
          Object.entries(templates).every(([k, v]) => ids.test(k) && isAbsolute(v)),
        'Use named templates with absolute paths.',
      );
    }
    const profiles = publicProfiles(app, remote);
    const names = remote ? app.templates || [] : Object.keys(templates);
    return {
      ...app,
      path: !remote && kind === 'web' ? validUrl(app.path) : app.path,
      public: {
        target: 'app:' + id, kind, label, runner, remote, profiles, templates: names,
        ...(kind === 'windows' && !remote ? { backend: app.backend ?? 'uia3' } : {}),
      },
    };
  });
}
