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
    const names = remote ? app.templates || [] : Object.keys(templates);
    return {
      ...app,
      path: !remote && kind === 'web' ? validUrl(app.path) : app.path,
      public: { target: 'app:' + id, kind, label, runner, remote, templates: names },
    };
  });
}
