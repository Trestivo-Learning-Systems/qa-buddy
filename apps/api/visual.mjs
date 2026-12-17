import { createHash, randomUUID } from 'node:crypto';
import { rename, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { PNG } from 'pngjs';
import { requireValid } from './http.mjs';

const root = resolve(process.env.QA_BUDDY_VISUAL_DIR || 'data/visuals');
const validId = (value) => /^[a-zA-Z0-9_.-]{1,180}$/.test(value);
export const visualCaseId = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
export const visualScope = ({ target, lane, testOptions = {} }) => {
  requireValid(
    typeof target === 'string' && target.length <= 240 && typeof lane === 'string' && lane.length <= 240,
    'Invalid visual baseline context.',
  );
  const condition = JSON.stringify({
    browser: testOptions.browser || 'chromium',
    locale: testOptions.locale || '',
    timezone: testOptions.timezone || '',
    network: testOptions.network || 'none',
  });
  return createHash('sha256').update(`${target}\0${lane}\0${condition}`).digest('hex').slice(0, 40);
};

const database = () => import('./db.mjs');

export async function ensureVisualTable(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS visual_baselines (
    scope TEXT NOT NULL, case_id TEXT NOT NULL, sha256 TEXT NOT NULL, path TEXT NOT NULL,
    approved_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(scope,case_id)
  )`);
}

function scoped(...parts) {
  requireValid(parts.every(validId), 'Invalid visual evidence identifier.');
  const file = resolve(root, ...parts);
  requireValid(file.startsWith(root + sep), 'Visual evidence path is outside the local store.');
  return file;
}

async function privateWrite(path, bytes) {
  const dir = join(path, '..');
  const parent = await lstat(dir);
  requireValid(parent.isDirectory() && !parent.isSymbolicLink(), 'Invalid visual directory.');
  const temp = join(dir, randomUUID() + '.tmp');
  await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}
async function privateFile(path) {
  requireValid(path.startsWith(root + sep), 'Invalid visual directory.');
  const relative = path.slice(root.length + 1).split(sep);
  let current = root;
  for (const part of relative.slice(0, -1)) {
    current = join(current, part);
    const parent = await lstat(current).catch(() => null);
    requireValid(
      parent?.isDirectory() && !parent.isSymbolicLink(),
      'Visual evidence path is unavailable.',
      404,
    );
  }
  const info = await lstat(path).catch(() => null);
  requireValid(info?.isFile() && !info.isSymbolicLink(), 'Visual evidence file is unavailable.', 404);
  return readFile(path);
}

export async function saveVisualCandidate({ campaignId, round, index, caseId, scope, png }) {
  requireValid(validId(campaignId) && validId(caseId) && validId(scope), 'Invalid visual evidence context.');
  requireValid(
    Number.isInteger(round) && round > 0 && Number.isInteger(index) && index >= 0,
    'Invalid visual evidence position.',
  );
  requireValid(
    Buffer.isBuffer(png) && png.length > 0 && png.length <= 8 * 1024 * 1024,
    'Visual evidence is invalid.',
  );
  const folder = scoped('candidates', campaignId, String(round));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = scoped('candidates', campaignId, String(round), `${index}.png`);
  await privateWrite(path, png);
  return {
    sha256: createHash('sha256').update(png).digest('hex'),
    bytes: png.length,
    candidateId: `${campaignId}.${round}.${index}`,
    caseId,
    scope,
  };
}

function candidatePath(campaignId, round, index) {
  requireValid(
    validId(campaignId) && Number.isInteger(round) && round > 0 && Number.isInteger(index) && index >= 0,
    'Invalid visual candidate request.',
  );
  return scoped('candidates', campaignId, String(round), `${index}.png`);
}

/** Read a stored guest visual candidate without exposing its local path. */
export async function readVisual({ campaignId, round, index }) {
  return privateFile(candidatePath(campaignId, round, index));
}

export async function compareVisual({ scope, caseId, png }) {
  requireValid(validId(scope) && validId(caseId), 'Invalid visual comparison context.');
  requireValid(Buffer.isBuffer(png), 'Visual comparison requires a PNG.');
  const { db } = await database();
  await ensureVisualTable(db);
  const baseline = (
    await db.query('SELECT sha256,path FROM visual_baselines WHERE scope=$1 AND case_id=$2', [scope, caseId])
  ).rows[0];
  if (!baseline) return { state: 'needs-approval', sha256: createHash('sha256').update(png).digest('hex') };
  // Upgrades can move a workspace. Only use the content-addressed copy inside this installation.
  const path = baseline.path.startsWith(root + sep)
    ? baseline.path
    : scoped('baselines', scope, baseline.sha256 + '.png');
  const bytes = await privateFile(path);
  requireValid(createHash('sha256').update(bytes).digest('hex') === baseline.sha256, 'Visual baseline changed after approval.', 409);
  return comparePixels(PNG.sync.read(bytes), PNG.sync.read(png), png, baseline.sha256);
}

export function comparePixels(before, after, png, baselineHash) {

  if (before.width !== after.width || before.height !== after.height)
    return {
      state: 'changed',
      sha256: createHash('sha256').update(png).digest('hex'),
      difference: 100,
      baseline: baselineHash,
      changedPixels: after.width * after.height,
      bounds: { x: 0, y: 0, width: after.width, height: after.height },
    };
  let changed = 0;
  let minX = before.width;
  let minY = before.height;
  let maxX = -1;
  let maxY = -1;
  for (let index = 0; index < before.data.length; index += 4) {
    if (
      Math.abs(before.data[index] - after.data[index]) +
        Math.abs(before.data[index + 1] - after.data[index + 1]) +
        Math.abs(before.data[index + 2] - after.data[index + 2]) >
      18
    ) {
      changed++;
      const pixel = index / 4;
      const x = pixel % before.width;
      const y = Math.floor(pixel / before.width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const difference = Math.round((10000 * changed) / (before.data.length / 4)) / 100;
  const bounds = changed
    ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
    : null;
  return {
    state: changed === 0 ? 'matched' : 'changed',
    sha256: createHash('sha256').update(png).digest('hex'),
    baseline: baselineHash,
    difference,
    changedPixels: changed,
    bounds,
  };
}

/** Approve a guest candidate from a saved campaign result as its campaign-scoped baseline. */
export async function approveVisual({ campaignId, round, index }) {
  requireValid(
    validId(campaignId) && Number.isInteger(round) && Number.isInteger(index),
    'Invalid visual approval request.',
  );
  const { transaction } = await database();
  return transaction(async (client) => {
    await ensureVisualTable(client);
    const current = (await client.query('SELECT state FROM campaigns WHERE id=$1 FOR UPDATE', [campaignId]))
      .rows[0];
    requireValid(current, 'Campaign not found.', 404);
    const state = current.state;
    requireValid(
      !state.profiles?.length && !['testing', 'reporting'].includes(state.status),
      'Wait for a completed guest campaign.',
      409,
    );
    const result = state.results?.find((item) => item.round === round);
    const test = result?.tests?.[index];
    const visual = test?.quality?.visual;
    requireValid(
      test && !test.profile && visual?.candidateId && visual?.caseId,
      'A guest visual candidate is required.',
      409,
    );
    const candidate = candidatePath(campaignId, round, index);
    const bytes = await privateFile(candidate);
    const scope =
      visual.scope ||
      visualScope({ target: state.target, lane: test.project || '', testOptions: state.testOptions });
    const hash = createHash('sha256').update(bytes).digest('hex');
    requireValid(hash === visual.sha256, 'Visual candidate changed after capture.', 409);
    const target = scoped('baselines', scope, `${hash}.png`);
    await mkdir(join(root, 'baselines', scope), { recursive: true, mode: 0o700 });
    await privateWrite(target, bytes);
    await client.query(
      `INSERT INTO visual_baselines(scope,case_id,sha256,path) VALUES($1,$2,$3,$4)
       ON CONFLICT(scope,case_id) DO UPDATE SET sha256=excluded.sha256,path=excluded.path,approved_at=now()`,
      [scope, visual.caseId, hash, target],
    );
    test.quality.visual = {
      ...visual,
      state: 'approved',
      baseline: hash,
      approvedAt: new Date().toISOString(),
    };
    await client.query('UPDATE campaigns SET state=$2,updated_at=now() WHERE id=$1', [campaignId, state]);
    return { campaignId, round, index, caseId: visual.caseId, sha256: hash, state: 'approved' };
  });
}
