import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
} from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  lstat,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { requireValid } from './http.mjs';

const exec = promisify(execFile);
const format = 'qa-buddy-backup-1';
// Keep this aligned with db.mjs and visual.mjs. Never enumerate the schema.
const tables = [
  'workflow_reports',
  'research_settings',
  'learning_journals',
  'handbook_pages',
  'knowledge_events',
  'test_identities',
  'test_library',
  'web_sites',
  'auth_factors',
  'auth_profiles',
  'auth_events',
  'campaigns',
  'runs',
  'tests',
  'attempts',
  'artifacts',
  'visual_baselines',
];
const mandatoryTables = [
  'learning_journals',
  'test_library',
  'campaigns',
  'runs',
  'tests',
  'attempts',
  'artifacts',
];
const deleteOrder = [
  'workflow_reports',
  'research_settings',
  'visual_baselines',
  'artifacts',
  'attempts',
  'tests',
  'runs',
  'campaigns',
  'auth_events',
  'auth_profiles',
  'auth_factors',
  'web_sites',
  'test_library',
  'test_identities',
  'knowledge_events',
  'handbook_pages',
  'learning_journals',
];
const insertOrder = [...deleteOrder].reverse();
const quoted = (name) => '"' + name.replaceAll('"', '""') + '"';
const canonical = (snapshot) =>
  JSON.stringify({
    format: snapshot.format,
    createdAt: snapshot.createdAt,
    nonce: snapshot.nonce,
    tables: snapshot.tables,
    privateConfig: snapshot.privateConfig || null,
    ...(snapshot.evidenceFiles ? { evidenceFiles: snapshot.evidenceFiles } : {}),
    ...(snapshot.visualPathMap ? { visualPathMap: snapshot.visualPathMap } : {}),
  });
const maxBackupBytes = 45 * 1024 * 1024;
const maxEvidenceBytes = 24 * 1024 * 1024;
const maxEvidenceFiles = 2000;
const safeAssetPath = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 300 &&
  value.split('/').every((part) => /^[A-Za-z0-9_.-]{1,180}$/.test(part) && part !== '.' && part !== '..');
function contained(base, target) {
  const value = relative(resolve(base), resolve(target));
  return !isAbsolute(value) && !value.startsWith('..' + sep) && value !== '..';
}

function recoveryKey(value) {
  requireValid(
    typeof value === 'string' && value.length >= 16 && value.length <= 512,
    'Use a recovery passphrase of at least 16 characters.',
  );
  return value;
}
const sealedSnapshots = new WeakSet();
function encrypt(value, passphrase) {
  const salt = randomBytes(16),
    iv = randomBytes(12),
    key = scryptSync(recoveryKey(passphrase), salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const text = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    algorithm: 'aes-256-gcm+scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: text.toString('base64'),
  };
}
function decrypt(value, passphrase) {
  requireValid(
    value?.algorithm === 'aes-256-gcm+scrypt' &&
      [value.salt, value.iv, value.tag, value.ciphertext].every((part) => typeof part === 'string'),
    'Private configuration envelope is invalid.',
  );
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      scryptSync(recoveryKey(passphrase), Buffer.from(value.salt, 'base64'), 32),
      Buffer.from(value.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return JSON.parse(
      Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString(
        'utf8',
      ),
    );
  } catch {
    requireValid(false, 'Recovery passphrase does not unlock this private configuration.', 403);
  }
}

function signer(env) {
  const key = env.PACK_AUTH_STATE_KEY;
  requireValid(typeof key === 'string' && key.length >= 32, 'Backups require PACK_AUTH_STATE_KEY.', 503);
  return (value) => createHmac('sha256', key).update(value).digest('hex');
}
function checkShape(value) {
  requireValid(
    value && typeof value === 'object' && !Array.isArray(value),
    'Upload a QA Buddy backup JSON object.',
  );
  requireValid(
    value.format === format && typeof value.createdAt === 'string' && typeof value.nonce === 'string',
    'Unsupported backup format.',
  );
  requireValid(
    value.tables && typeof value.tables === 'object' && !Array.isArray(value.tables),
    'Backup tables are invalid.',
  );
  requireValid(
    typeof value.signature === 'string' && /^[a-f0-9]{64}$/.test(value.signature),
    'Backup signature is invalid.',
  );
  requireValid(
    Buffer.byteLength(JSON.stringify(value)) <= maxBackupBytes,
    'Backup exceeds the 45 MiB maintenance limit. Split or archive evidence separately.',
    413,
  );
  for (const [name, rows] of Object.entries(value.tables))
    requireValid(
      tables.includes(name) && Array.isArray(rows) && rows.length <= 100000,
      'Backup contains an unsupported table.',
    );
  checkEvidenceFiles(value.evidenceFiles);
  if (value.visualPathMap !== undefined)
    requireValid(
      value.visualPathMap &&
        typeof value.visualPathMap === 'object' &&
        !Array.isArray(value.visualPathMap) &&
        Object.entries(value.visualPathMap).every(
          ([from, to]) => typeof from === 'string' && safeAssetPath(to) && to.startsWith('visuals/'),
        ),
      'Visual evidence map is invalid.',
    );
}
function unseal(value, recoveryPassphrase) {
  if (value?.format !== 'qa-buddy-recovery-1') return value;
  requireValid(recoveryPassphrase, 'A recovery passphrase is required for this private backup.', 403);
  requireValid(
    Buffer.byteLength(JSON.stringify(value)) <= maxBackupBytes,
    'Backup exceeds the 45 MiB maintenance limit.',
    413,
  );
  const snapshot = decrypt(value.recoveryEnvelope, recoveryPassphrase);
  // AES-GCM authenticates every byte of the sealed payload. Keep this marker in memory
  // so an unwrapped JSON object cannot claim the transfer-only verification path.
  sealedSnapshots.add(snapshot);
  return snapshot;
}
async function present(pool, name) {
  const { rows } = await pool.query('SELECT to_regclass(current_schema() || $1) AS table', ['.' + name]);
  return Boolean(rows[0]?.table);
}
async function active(pool) {
  const { rows } = await pool.query(
    "SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1",
  );
  return Boolean(rows.length);
}

async function readAssetTree(root, base, store) {
  const files = [];
  let total = 0;
  const rootInfo = await lstat(base).catch((error) =>
    error.code === 'ENOENT' ? null : Promise.reject(error),
  );
  if (!rootInfo) return files;
  requireValid(
    (await realpath(base)) === resolve(await realpath(root), relative(root, base)),
    'Evidence storage cannot contain symbolic links.',
  );
  requireValid(
    rootInfo.isDirectory() && !rootInfo.isSymbolicLink(),
    'Evidence storage must be a regular directory.',
  );
  async function walk(directory, prefix = '') {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      requireValid(safeAssetPath(entry.name), 'Evidence storage contains an unsafe file name.');
      const path = join(directory, entry.name);
      const relativePath = prefix ? prefix + '/' + entry.name : entry.name;
      const info = await lstat(path);
      requireValid(!info.isSymbolicLink(), 'Evidence storage contains a symbolic link.');
      if (info.isDirectory()) await walk(path, relativePath);
      else {
        requireValid(
          info.isFile() && relativePath.endsWith('.png'),
          'Only regular PNG evidence files can be recovered.',
        );
        requireValid(files.length < maxEvidenceFiles, 'Evidence backup contains too many files.');
        requireValid(
          (total += info.size) <= maxEvidenceBytes && info.size <= 8 * 1024 * 1024,
          'Evidence exceeds the 24 MiB recovery limit.',
        );
        const bytes = await readFile(path);
        requireValid(
          bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
          'Evidence storage contains an invalid PNG.',
        );
        files.push({
          store,
          path: relativePath,
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          data: bytes.toString('base64'),
        });
      }
    }
  }
  await walk(base);
  return files;
}
function checkEvidenceFiles(value) {
  if (value === undefined) return;
  requireValid(Array.isArray(value) && value.length <= maxEvidenceFiles, 'Evidence payload is invalid.');
  let total = 0;
  for (const file of value) {
    requireValid(
      file &&
        (file.store === 'evidence' || file.store === 'visuals') &&
        safeAssetPath(file.path) &&
        file.path.endsWith('.png') &&
        Number.isInteger(file.bytes) &&
        file.bytes >= 8 &&
        file.bytes <= 8 * 1024 * 1024 &&
        /^[a-f0-9]{64}$/.test(file.sha256) &&
        typeof file.data === 'string',
      'Evidence payload is invalid.',
    );
    const bytes = Buffer.from(file.data, 'base64');
    requireValid(
      bytes.length === file.bytes &&
        bytes.toString('base64') === file.data &&
        bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
        createHash('sha256').update(bytes).digest('hex') === file.sha256 &&
        (total += bytes.length) <= maxEvidenceBytes,
      'Evidence payload is invalid.',
    );
  }
}
function validateEvidenceReferences(snapshot) {
  const files = snapshot.evidenceFiles || [];
  const evidence = new Set(files.filter((file) => file.store === 'evidence').map((file) => file.path));
  const visuals = new Map(
    files.filter((file) => file.store === 'visuals').map((file) => ['visuals/' + file.path, file.sha256]),
  );
  for (const row of snapshot.tables.artifacts || []) {
    const match = typeof row.path === 'string' && row.path.match(/^\/api\/evidence\/([a-f0-9-]{36}\.png)$/i);
    if (match)
      requireValid(
        evidence.has(match[1]),
        'Evidence backup is missing a screenshot referenced by the database.',
      );
  }
  for (const row of snapshot.tables.visual_baselines || [])
    requireValid(
      typeof snapshot.visualPathMap?.[row.path] === 'string' &&
        visuals.get(snapshot.visualPathMap[row.path]) === row.sha256 &&
        !!row.sha256,
      'Evidence backup is missing a visual baseline referenced by the database.',
    );
}
async function safeDirectory(root, directory) {
  requireValid(contained(root, directory), 'Evidence recovery path is invalid.');
  let current = resolve(root);
  for (const part of relative(root, directory).split(sep).filter(Boolean)) {
    current = join(current, part);
    const info = await lstat(current).catch((error) =>
      error.code === 'ENOENT' ? null : Promise.reject(error),
    );
    if (!info) await mkdir(current, { mode: 0o700 });
    else
      requireValid(
        info.isDirectory() && !info.isSymbolicLink(),
        'Evidence destination contains a symbolic link or non-directory.',
      );
  }
}
async function installEvidence(root, env, files) {
  const evidenceRoot = resolve(root, 'data/evidence');
  const visualRoot = resolve(root, env.QA_BUDDY_VISUAL_DIR || 'data/visuals');
  requireValid(
    contained(root, evidenceRoot) && contained(root, visualRoot),
    'Evidence recovery only supports storage inside this installation.',
  );
  const planned = [];
  for (const file of files) {
    const base = file.store === 'evidence' ? evidenceRoot : visualRoot;
    const output = resolve(base, ...file.path.split('/'));
    requireValid(contained(base, output), 'Evidence recovery path is invalid.');
    await safeDirectory(root, join(output, '..'));
    const current = await lstat(output).catch((error) =>
      error.code === 'ENOENT' ? null : Promise.reject(error),
    );
    if (current) {
      requireValid(
        current.isFile() && !current.isSymbolicLink(),
        'Evidence destination is not a regular file.',
      );
      const digest = createHash('sha256')
        .update(await readFile(output))
        .digest('hex');
      requireValid(
        digest === file.sha256,
        'Evidence destination conflicts with this backup; no files were restored.',
      );
    } else planned.push({ file, output });
  }
  const added = [];
  try {
    for (const { file, output } of planned) {
      const handle = await open(output, 'wx', 0o600);
      added.push(output);
      try {
        await handle.writeFile(Buffer.from(file.data, 'base64'));
      } finally {
        await handle.close();
      }
    }
    return { added, visualRoot };
  } catch (error) {
    await Promise.all(added.map((path) => rm(path, { force: true })));
    throw error;
  }
}

export function createMaintenance({ pool, transaction, env = process.env, root = process.cwd() } = {}) {
  requireValid(pool && transaction, 'Maintenance database is unavailable.', 503);
  const sign = (value) => signer(env)(value);
  async function backup({ includePrivateConfig = false, includeEvidence = false, recoveryPassphrase } = {}) {
    requireValid(typeof includePrivateConfig === 'boolean', 'Choose a backup format.');
    requireValid(
      typeof includeEvidence === 'boolean' && (!includeEvidence || includePrivateConfig),
      'Evidence recovery requires an encrypted backup.',
    );
    if (includePrivateConfig) recoveryKey(recoveryPassphrase);
    const contents = {};
    await transaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      // A read-only transaction cannot take a table lock on all PostgreSQL
      // deployments.  The repeatable-read snapshot makes the campaign check
      // and exported rows mutually consistent without that write-like lock.
      requireValid(!(await active(client)), 'Stop active campaigns before creating a backup.', 409);
      for (const name of tables)
        if (await present(client, name))
          contents[name] = (await client.query('SELECT * FROM ' + quoted(name))).rows;
    });
    let privateConfig;
    if (includePrivateConfig) {
      const files = {};
      for (const name of ['.env', 'data/apps.json', 'data/paired-runners.enc']) {
        const path = resolve(root, name);
        try {
          const info = await lstat(path);
          requireValid(
            info.isFile() &&
              relative(await realpath(root), await realpath(path)) === name.split('/').join(sep),
            'Private backup needs regular configuration files in this installation.',
          );
          files[name] = await readFile(path, 'utf8');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      privateConfig = encrypt({ files }, recoveryPassphrase);
    }
    let evidenceFiles, visualPathMap;
    if (includeEvidence) {
      const evidenceRoot = resolve(root, 'data/evidence');
      const visualRoot = resolve(root, env.QA_BUDDY_VISUAL_DIR || 'data/visuals');
      requireValid(
        contained(root, evidenceRoot) && contained(root, visualRoot),
        'Evidence recovery only supports storage inside this installation.',
      );
      evidenceFiles = [
        ...(await readAssetTree(root, evidenceRoot, 'evidence')),
        ...(await readAssetTree(root, visualRoot, 'visuals')),
      ];
      const bundledVisuals = new Set(
        evidenceFiles.filter((file) => file.store === 'visuals').map((file) => file.path),
      );
      visualPathMap = Object.fromEntries(
        (contents.visual_baselines || []).flatMap((row) => {
          if (typeof row.path !== 'string') return [];
          // A side-by-side update preserves the database but changes the installation root.
          const path = contained(visualRoot, row.path)
            ? relative(visualRoot, row.path).split(sep).join('/')
            : 'baselines/' + row.scope + '/' + row.sha256 + '.png';
          return bundledVisuals.has(path) ? [[row.path, 'visuals/' + path]] : [];
        }),
      );
    }
    const snapshot = {
      format,
      createdAt: new Date().toISOString(),
      nonce: randomUUID(),
      tables: contents,
      ...(privateConfig ? { privateConfig } : {}),
      ...(evidenceFiles ? { evidenceFiles, visualPathMap } : {}),
    };
    const signed = { ...snapshot, signature: sign(canonical(snapshot)) };
    checkShape(signed);
    if (includeEvidence) validateEvidenceReferences(signed);
    if (includePrivateConfig) {
      const sealed = {
        format: 'qa-buddy-recovery-1',
        createdAt: snapshot.createdAt,
        nonce: snapshot.nonce,
        recoveryEnvelope: encrypt(signed, recoveryPassphrase),
      };
      requireValid(
        Buffer.byteLength(JSON.stringify(sealed)) <= maxBackupBytes,
        'Backup exceeds the 45 MiB maintenance limit. Split or archive evidence separately.',
        413,
      );
      return sealed;
    }
    requireValid(
      Buffer.byteLength(JSON.stringify(signed)) <= maxBackupBytes,
      'Backup exceeds the 45 MiB maintenance limit. Split or archive evidence separately.',
      413,
    );
    return signed;
  }
  function inspect(snapshot, { recoveryPassphrase } = {}) {
    snapshot = unseal(snapshot, recoveryPassphrase);
    checkShape(snapshot);
    const local = sign(canonical(snapshot)) === snapshot.signature;
    const recovered = sealedSnapshots.has(snapshot);
    requireValid(
      local || recovered,
      'Backup signature does not match this installation. Supply the recovery passphrase for a sealed transfer backup.',
      403,
    );
    for (const name of mandatoryTables)
      requireValid(
        Array.isArray(snapshot.tables[name]),
        'Backup is missing required QA Buddy table ' + name + '.',
      );
    const counts = Object.fromEntries(
      Object.entries(snapshot.tables).map(([name, rows]) => [name, rows.length]),
    );
    return {
      createdAt: snapshot.createdAt,
      tables: counts,
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      evidenceFiles: snapshot.evidenceFiles?.length || 0,
      evidenceBytes: (snapshot.evidenceFiles || []).reduce((sum, file) => sum + file.bytes, 0),
      token: sign(snapshot.signature).slice(0, 16),
      transferred: Boolean(recovered && !local),
    };
  }
  async function restore(
    snapshot,
    confirmation,
    { restorePrivateConfig = false, restoreEvidence = false, recoveryPassphrase } = {},
  ) {
    snapshot = unseal(snapshot, recoveryPassphrase);
    const info = inspect(snapshot, { recoveryPassphrase });
    const config = restorePrivateConfig ? decrypt(snapshot.privateConfig, recoveryPassphrase) : null;
    requireValid(
      typeof restoreEvidence === 'boolean' && (!restoreEvidence || sealedSnapshots.has(snapshot)),
      'Evidence recovery requires an encrypted backup.',
    );
    if (restoreEvidence) {
      requireValid(Array.isArray(snapshot.evidenceFiles), 'This backup does not include evidence files.');
      validateEvidenceReferences(snapshot);
    }
    requireValid(
      confirmation ===
        'RESTORE ' + info.token + (config ? ' CONFIG' : '') + (restoreEvidence ? ' EVIDENCE' : ''),
      'Type the displayed restore confirmation exactly.',
    );
    for (const name of mandatoryTables)
      requireValid(
        await present(pool, name),
        'This installation is missing required QA Buddy table ' + name + '.',
        503,
      );
    let recoveredConfig = null,
      installedEvidence = null;
    if (config) {
      requireValid(
        config?.files && typeof config.files === 'object',
        'Private configuration payload is invalid.',
      );
      for (const [name, value] of Object.entries(config.files))
        requireValid(
          ['.env', 'data/apps.json', 'data/paired-runners.enc'].includes(name) && typeof value === 'string',
          'Private configuration contains an invalid file.',
        );
      const parent = resolve(root, 'data', 'recovered-config');
      await safeDirectory(root, parent);
      recoveredConfig = await mkdtemp(join(parent, 'recovery-'));
      try {
        for (const [name, value] of Object.entries(config.files)) {
          const output = resolve(recoveredConfig, name.replaceAll('/', '_'));
          await writeFile(output, value, { flag: 'wx', mode: 0o600 });
        }
      } catch (error) {
        await rm(recoveredConfig, { recursive: true, force: true });
        throw error;
      }
    }
    const restoreTables = restoreEvidence ? structuredClone(snapshot.tables) : snapshot.tables;
    try {
      await transaction(async (client) => {
        // Serialize restores and active campaign creation within this database only.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('qa-buddy-maintenance-restore'))");
        await client.query('LOCK TABLE "campaigns" IN SHARE ROW EXCLUSIVE MODE');
        requireValid(!(await active(client)), 'Stop active campaigns before restoring a backup.', 409);
        if (restoreEvidence) {
          installedEvidence = await installEvidence(root, env, snapshot.evidenceFiles);
          for (const row of restoreTables.visual_baselines || [])
            row.path = join(
              installedEvidence.visualRoot,
              ...snapshot.visualPathMap[row.path].slice('visuals/'.length).split('/'),
            );
        }
        const usable = Object.keys(restoreTables);
        for (const name of usable)
          requireValid(
            await present(client, name),
            'This installation does not support all tables in this backup.',
            409,
          );
        // Prevent station edits during replacement, including new library revisions.
        for (const name of insertOrder)
          if (usable.includes(name) && name !== 'campaigns')
            await client.query('LOCK TABLE ' + quoted(name) + ' IN SHARE ROW EXCLUSIVE MODE');
        for (const name of deleteOrder)
          if (usable.includes(name)) await client.query('DELETE FROM ' + quoted(name));
        for (const name of insertOrder.filter((name) => usable.includes(name))) {
          const rows = restoreTables[name];
          if (rows.length)
            await client.query(
              'INSERT INTO ' +
                quoted(name) +
                ' SELECT * FROM json_populate_recordset(NULL::' +
                quoted(name) +
                ', $1::json)',
              [JSON.stringify(rows)],
            );
        }
        for (const [name, column] of [
          ['knowledge_events', 'id'],
          ['test_library', 'id'],
          ['tests', 'id'],
          ['attempts', 'id'],
          ['artifacts', 'id'],
        ]) {
          if (!usable.includes(name)) continue;
          const sequence = (
            await client.query('SELECT pg_get_serial_sequence($1,$2) AS sequence', [name, column])
          ).rows[0]?.sequence;
          if (sequence)
            await client.query(
              'SELECT setval($1, COALESCE((SELECT MAX(' +
                quoted(column) +
                ') FROM ' +
                quoted(name) +
                '), 1), (SELECT COUNT(*) > 0 FROM ' +
                quoted(name) +
                '))',
              [sequence],
            );
        }
      });
    } catch (error) {
      if (recoveredConfig) await rm(recoveredConfig, { recursive: true, force: true });
      if (installedEvidence)
        await Promise.all(installedEvidence.added.map((path) => rm(path, { force: true })));
      throw error;
    }
    return {
      restored: info.total,
      tables: info.tables,
      recoveredConfig,
      restoredEvidence: installedEvidence?.added.length || 0,
    };
  }
  async function update() {
    let revision = null,
      dirty = null;
    try {
      revision = (await exec('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root })).stdout.trim();
      dirty = Boolean((await exec('git', ['status', '--porcelain'], { cwd: root })).stdout.trim());
    } catch {
      /* packaged installations omit Git */
    }
    const packageJson = JSON.parse(
      await readFile(
        env.QA_WORKER_SECRET ? new URL('../../package.json', import.meta.url) : join(root, 'package.json'),
        'utf8',
      ),
    );
    const release = await stat(join(root, 'artifacts', 'downloads', 'qa-buddy-windows-x64.zip'))
      .then((v) => v.mtime.toISOString())
      .catch(() => null);
    return {
      current: packageJson.version,
      revision,
      dirty,
      packagedWindowsRunnerAt: release,
      updatePolicy:
        'Check an approved source ZIP below. Back up and stop QA Buddy before running Stage Update in the infra/update folder. Review the new folder before switching. Keep the previous installation for rollback.',
    };
  }
  async function diagnostic() {
    const result = {
      createdAt: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      database: false,
      tables: {},
      activeCampaign: false,
      options: {},
    };
    try {
      result.database = Boolean((await pool.query('SELECT 1')).rows.length);
      result.activeCampaign = await active(pool);
      for (const name of tables)
        if (await present(pool, name))
          result.tables[name] = Number(
            (await pool.query('SELECT COUNT(*)::int AS n FROM ' + quoted(name))).rows[0].n,
          );
    } catch {
      result.database = false;
    }
    for (const name of [
      'PACK_VISION_MODEL',
      'PACK_FIXTURE_URL',
      'PACK_REPAIR_URL',
      'PACK_CALLBACK_TOKEN',
      'DATABASE_URL',
    ])
      result.options[name] = Boolean(env[name]);
    return result;
  }
  async function status() {
    return {
      backupScope:
        'Standard backups save the test library, campaigns, run history, sites and profiles as readable JSON for this installation. Choose encrypted recovery to include private configuration and, optionally, staged screenshots and visual baselines. Backups exclude sign-in accounts, browser state and downloaded packages.',
      update: await update(),
      diagnostic: await diagnostic(),
    };
  }
  return { backup, inspect, restore, update, diagnostic, status };
}

// Kept lazy so maintenance unit tests and static package tooling do not open a database.
export async function maintenance(path, input = {}) {
  const { db, transaction } = await import('./db.mjs');
  const service = createMaintenance({ pool: db, transaction, env: process.env, root: process.cwd() });
  if (path === '/api/maintenance') return service.status();
  if (path === '/api/maintenance/diagnostic') return service.diagnostic();
  if (path === '/api/maintenance/backup') return service.backup(input);
  if (path === '/api/maintenance/restore-check')
    return service.inspect(input.snapshot, { recoveryPassphrase: input.recoveryPassphrase });
  if (path === '/api/maintenance/restore')
    return service.restore(input.snapshot, input.confirmation, {
      restorePrivateConfig: input.restorePrivateConfig === true,
      restoreEvidence: input.restoreEvidence === true,
      recoveryPassphrase: input.recoveryPassphrase,
    });
  requireValid(false, 'Unknown maintenance action.', 404);
}
