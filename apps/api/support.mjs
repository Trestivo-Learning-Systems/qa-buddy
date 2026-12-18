import { createHmac, randomUUID } from 'node:crypto';
import { requireValid } from './http.mjs';
import packageInfo from '../../package.json' with { type: 'json' };

const maxCapture = 1024 * 1024;
const release = (version) =>
  typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
    ? { version, url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v' + version }
    : undefined;
const text = (value, label, limit) => {
  requireValid(
    typeof value === 'string' && value.trim() && value.length <= limit && !/[\x00-\x08\x0b-\x1f]/.test(value),
    `Provide a ${label} of up to ${limit} characters.`,
  );
  return value.trim();
};

function capture(value) {
  if (value == null) return undefined;
  requireValid(typeof value === 'string', 'Capture must be a PNG image.');
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  requireValid(match && match[1].length % 4 === 0, 'Capture must be a PNG image.');
  const bytes = Buffer.from(match[1], 'base64');
  requireValid(
    bytes.length > 0 &&
      bytes.length <= maxCapture &&
      bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    'Capture must be a PNG image up to 1 MB.',
  );
  return value;
}

function configured(env) {
  const raw = env.QA_BUDDY_SUPPORT_URL;
  const token = env.QA_BUDDY_SUPPORT_TOKEN;
  if (!raw && !token) return null;
  requireValid(
    typeof raw === 'string' && typeof token === 'string' && token.length >= 24,
    'Configure QA_BUDDY_SUPPORT_URL and QA_BUDDY_SUPPORT_TOKEN together.',
    503,
  );
  let base;
  try {
    base = new URL(raw);
  } catch {
    requireValid(false, 'Configure a valid support service URL.', 503);
  }
  requireValid(
    base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash,
    'Configure an HTTPS support service URL without credentials, query or fragment.',
    503,
  );
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return base;
}

function safeReport(value) {
  if (!value || typeof value !== 'object') return null;
  const ready = value.status === 'ready' && release(value.release?.version);
  if (
    typeof value.id !== 'string' ||
    !/^[a-f\d-]{36}$/i.test(value.id) ||
    typeof value.title !== 'string' ||
    !value.title.trim() ||
    value.title.length > 160 ||
    typeof value.status !== 'string' ||
    !['queued', 'reviewing', 'needs-review', 'ready'].includes(value.status) ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt))
  )
    return null;
  return {
    id: value.id,
    title: value.title,
    status: value.status,
    createdAt: value.createdAt,
    ...(ready ? { release: ready } : {}),
  };
}

function safeStatus(value) {
  requireValid(
    value && typeof value === 'object' && Array.isArray(value.reports),
    'Support service returned an invalid response.',
    502,
  );
  const reports = value.reports.map(safeReport).filter(Boolean).slice(0, 100);
  requireValid(
    reports.length === value.reports.length || value.reports.length > 100,
    'Support service returned an invalid response.',
    502,
  );
  return { reports };
}

// The remote service receives a stable opaque owner key. It cannot recover a QA Buddy user or project name from it.
export function supportService(env = process.env, request = fetch) {
  const base = configured(env);
  const owner = (member, project = env.QA_WORKER_SCHEMA || 'default') => {
    requireValid(typeof member?.name === 'string' && member.name, 'Sign in to QA Buddy.', 401);
    requireValid(
      typeof env.PACK_AUTH_STATE_KEY === 'string' && env.PACK_AUTH_STATE_KEY.length >= 24,
      'Configure the local authentication state key before enabling issue reporting.',
      503,
    );
    return createHmac('sha256', env.PACK_AUTH_STATE_KEY)
      .update(JSON.stringify([project, member.name, member.device || 'local']))
      .digest('hex');
  };
  async function call(path, options) {
    try {
      const response = await request(new URL(path, base), {
        redirect: 'error',
        signal: AbortSignal.timeout(45000),
        headers: {
          authorization: 'Bearer ' + env.QA_BUDDY_SUPPORT_TOKEN,
          'content-type': 'application/json',
        },
        ...options,
      });
      requireValid(response.ok, 'Support service is unavailable. Try again later.', 502);
      return await response.json();
    } catch (error) {
      if (error.status) throw error;
      requireValid(false, 'Support service is unavailable. Try again later.', 502);
    }
  }
  return {
    enabled: !!base,
    async get(member) {
      if (!base) return { enabled: false, reports: [] };
      const result = safeStatus(await call('status?owner=' + owner(member), { method: 'GET' }));
      return { enabled: true, ...result };
    },
    async create(member, input) {
      requireValid(base, 'Issue reporting is not configured.', 503);
      requireValid(member.role !== 'viewer', 'Tester access required.', 403);
      const id = randomUUID();
      const result = await call('reports', {
        method: 'POST',
        body: JSON.stringify({
          id,
          owner: owner(member),
          title: text(input?.title, 'title', 160),
          description: text(input?.description, 'description', 6000),
          capture: capture(input?.capture),
          version: env.QA_BUDDY_VERSION || env.npm_package_version || packageInfo.version,
        }),
      });
      requireValid(result && result.id === id, 'Support service did not confirm the report.', 502);
      return { id };
    },
  };
}
