import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const digest = (value) => createHash('sha256').update(value).digest('hex');
export function memoryStore() {
  const values = new Map();
  return {
    async read(key) {
      return values.get(key) || { value: null };
    },
    async put(key, value, etag) {
      if (values.get(key)?.etag !== etag) return false;
      values.set(key, { value, etag: randomUUID() });
      return true;
    },
    async remove(key) {
      values.delete(key);
    },
  };
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const sha = /^[a-f0-9]{64}$/;
const valid = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !/[\x00-\x08\x0b-\x1f]/.test(s);
const response = (status, body = {}) => ({ status, body });
const day = 86400000;
export function createRelay({ store, clientHash, reviewHash, now = Date.now }) {
  if (!sha.test(clientHash) || !sha.test(reviewHash) || clientHash === reviewHash)
    throw Error('Invalid service keys');
  return async ({ method, path, authorization, body = {} }) => {
    const url = new URL(path, 'https://relay.invalid');
    const route = method + ' ' + url.pathname;
    const reviewer = ['POST /claim', 'POST /resolve', 'POST /complete'].includes(route);
    if (!reviewer && !['POST /reports', 'GET /status'].includes(route)) return response(404);
    if (
      !/^Bearer \S{24,512}$/.test(authorization) ||
      !timingSafeEqual(
        Buffer.from(digest(authorization.slice(7))),
        Buffer.from(reviewer ? reviewHash : clientHash),
      )
    )
      return response(401);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return response(400);
    const { id, owner, title, description, capture, version } = body;
    const time = Number(now());
    for (let attempt = 0; attempt < 8; attempt++) {
      const { value, etag } = await store.read('index');
      const all = value ?? [];
      const records = all.filter((r) => time - r.created < 30 * day);
      let result;
      if (route === 'GET /status') {
        const key = url.searchParams.get('owner');
        if (!sha.test(key)) return response(400);
        return response(200, {
          reports: records
            .filter((r) => r.owner === key)
            .reverse()
            .slice(0, 100)
            .map(({ id, title, status, created, release }) => ({
              id,
              title,
              status,
              createdAt: new Date(created).toISOString(),
              ...(release ? { release } : {}),
            })),
        });
      }
      if (route === 'POST /reports') {
        if (
          typeof id !== 'string' ||
          !uuid.test(id) ||
          typeof owner !== 'string' ||
          !sha.test(owner) ||
          !valid(title, 160) ||
          !valid(description, 6000) ||
          !valid(version, 80)
        )
          return response(400);
        if (records.some((r) => r.id === id)) return response(409);
        if (
          records.length >= 1000 ||
          records.filter((r) => r.owner === owner && time - r.created < 3600000).length >= 20
        )
          return response(429);
        const record = { id, owner, title, description, version, created: time, status: 'queued' };
        if (capture != null) {
          if (
            typeof capture !== 'string' ||
            capture.length > 1398126 ||
            !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(capture)
          )
            return response(400);
          const data = Buffer.from(capture.slice(22), 'base64');
          if (
            data.length > 1048576 ||
            data.toString('base64') !== capture.slice(22) ||
            data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
          )
            return response(400);
          record.image = 'images/' + id + '-' + digest(data);
          await store.put(record.image, capture, undefined);
        }
        records.push(record);
        result = response(201, { id });
      } else if (route === 'POST /claim') {
        const index = records.findIndex(
          (r) => r.status === 'queued' || (r.status === 'reviewing' && r.until <= time),
        );
        if (index < 0 && records.length === all.length) return response(200, { report: null });
        let report = null;
        if (index >= 0) {
          const r = (records[index] = {
            ...records[index],
            status: 'reviewing',
            lease: randomUUID(),
            until: time + 45 * 60000,
          });
          report = {
            id: r.id,
            title: r.title,
            description: r.description,
            version: r.version,
            lease: r.lease,
          };
          if (r.image) {
            report.capture = (await store.read(r.image)).value;
            if (!report.capture) return response(503);
          }
        }
        result = response(200, { report });
      } else {
        const i = records.findIndex((r) => r.id === id);
        const r = records[i];
        if (route === 'POST /complete') {
          if (!r || r.status !== 'needs-review' || body.status !== 'ready') return response(409);
        } else if (!r || r.status !== 'reviewing' || r.lease !== body.lease || r.until <= time)
          return response(409);
        const { status, release } = body;
        if (!['needs-review', 'ready'].includes(status)) return response(400);
        const updated = { ...r, status };
        delete updated.lease;
        delete updated.until;
        if (status === 'ready') {
          if (
            typeof release?.version !== 'string' ||
            !/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(release.version) ||
            release.url !==
              'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v' + release.version
          )
            return response(400);
          updated.release = { version: release.version, url: release.url };
        }
        records[i] = updated;
        result = response(200, { ok: true });
      }
      if (await store.put('index', records, etag)) {
        for (const expired of all.filter((r) => time - r.created >= 30 * day && r.image))
          await store.remove(expired.image);
        return result;
      }
    }
    return response(503);
  };
}
