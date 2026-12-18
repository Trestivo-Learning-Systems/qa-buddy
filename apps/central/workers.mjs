import { fork } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { mkdir, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { requireValid as check } from '../api/http.mjs';

const entry = new URL('../api/server.mjs', import.meta.url);
const keys = [
  'PATH',
  'PACK_VIDEO_FFMPEG',
  'PACK_VIDEO_DIR',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'TEMP',
  'TMP',
  'TMPDIR',
  'CFFIXED_USER_HOME',
  'PLAYWRIGHT_BROWSERS_PATH',
  'APP_PORT',
  'PACK_PARALLEL_RUNNERS',
  'PACK_RUNNER_SSH_HOSTS',
  'QA_BUDDY_SUPPORT_URL',
  'QA_BUDDY_SUPPORT_TOKEN',
  'QA_BUDDY_VERSION',
  'DATABASE_URL',
  'PACK_DB_PASSWORD',
  'PGSSLMODE',
  'PGSSLROOTCERT',
];
async function privateFolder(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  check(info.isDirectory() && !info.isSymbolicLink(), 'Use a private directory for project storage.', 503);
}

export function workers(env, relay) {
  const active = new Map();
  const children = new Set();
  let closed = false;
  async function start(project) {
    const basic = project.id === 'default';
    check(
      basic
        ? !project.space
        : /^qb_[0-9a-f]{32}$/.test(project.space) && project.space === 'qb_' + project.id.replaceAll('-', ''),
      'Invalid project storage.',
      503,
    );
    const cwd = basic ? process.cwd() : resolve('data/projects', project.space);
    const config = basic
      ? { ...env }
      : Object.fromEntries(keys.filter((k) => env[k]).map((k) => [k, env[k]]));
    if (!basic) {
      // Other projects must not inherit an external vision destination or its credentials by default.
      if (env.PACK_VISION_SHARED === '1') {
        for (const key of [
          'PACK_VISION_MODEL',
          'PACK_VISION_ROUTES',
          ...Object.keys(env).filter((key) => /^PACK_VISION_KEY_[A-Z0-9_]+$/.test(key)),
          'PACK_VISION_URL',
          'PACK_VISION_KEY',
          'PACK_VISION_PORT',
          'PACK_VISION_OCR',
        ])
          if (env[key]) config[key] = env[key];
      }
      if (env.PACK_RESEARCH_SHARED === '1') {
        for (const key of [
          'PACK_RESEARCH_CONFLUENCE_SITE',
          'PACK_RESEARCH_CONFLUENCE_EMAIL',
          'PACK_RESEARCH_CONFLUENCE_TOKEN',
          'PACK_RESEARCH_SPACE_KEY',
          'PACK_GRAPH_SEARCH_TOKEN',
          'PACK_GRAPH_REGION',
          'PACK_SHAREPOINT_SITE',
          'PACK_BRAVE_SEARCH_KEY',
        ])
          if (env[key]) config[key] = env[key];
      }
      for (const path of ['data', 'data/projects', cwd, join(cwd, 'data')]) await privateFolder(path);
      const options = '-c search_path=' + project.space;
      if (config.DATABASE_URL) {
        const connection = new URL(config.DATABASE_URL);
        connection.searchParams.set('options', options);
        config.DATABASE_URL = connection.href;
      }
      config.PGOPTIONS = options;
      config.PACK_AUTH_STATE_KEY = createHmac('sha256', env.PACK_AUTH_STATE_KEY)
        .update(project.space)
        .digest('hex');
    }
    for (const k of Object.keys(config))
      if (/^PACK_(CENTRAL_|ENTRA_|MEMBER_|TEAM_FILE|CALLBACK_TOKEN)/.test(k)) delete config[k];
    const token = randomBytes(32).toString('hex');
    check(!closed, 'Server stopping.', 503);
    const child = fork(entry, [], {
      cwd,
      execArgv: [],
      env: {
        ...config,
        API_PORT: '0',
        QA_WORKER_SECRET: token,
        QA_WORKER_SCHEMA: project.space || '',
        QA_DOWNLOADS: resolve('artifacts/downloads'),
      },
    });
    children.add(child);
    relay.attach(child);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(Error('Project failed to start.'));
      }, 30000);
      const started = ({ port }) => {
        if (!port) return;
        child.off('message', started);
        clearTimeout(timer);
        resolve({ port, token, child });
      };
      child.on('message', started);
      child.once('error', reject);
      child.once('exit', () => {
        children.delete(child);
        active.delete(project.id);
        clearTimeout(timer);
        reject(Error('Project service stopped.'));
      });
    });
  }
  function open(project) {
    if (!active.has(project.id))
      active.set(
        project.id,
        start(project).catch((error) => {
          active.delete(project.id);
          throw error;
        }),
      );
    return active.get(project.id);
  }
  async function request(project, person, path, data) {
    const { port, token } = await open(project);
    const origin = 'http://127.0.0.1:' + port;
    const url = new URL(path, origin);
    check(url.origin === origin && url.pathname.startsWith('/api/'), 'Unknown route.', 404);
    const identity = Buffer.from(
      JSON.stringify({ role: project.role, name: person.name, admin: person.admin }),
    ).toString('base64url');
    return fetch(url, {
      method: data === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-qa-worker': token, 'x-qa-identity': identity },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  }
  async function api(project, person, path, data) {
    const result = await request(project, person, path, data);
    const body = await result.json();
    check(result.ok, body.error || 'Project request failed.', result.status);
    return body;
  }
  async function exchange(project, target, assignment) {
    const { child } = await open(project);
    return new Promise((resolve, reject) => {
      const id = randomBytes(16).toString('hex');
      const finish = (error, result) => {
        clearTimeout(timer);
        child.off('message', listener);
        if (error) reject(Object.assign(Error(error), { status: 409 }));
        else resolve(result);
      };
      const listener = (message) => {
        if (message.id === id) finish(message.error, message.result);
      };
      const timer = setTimeout(() => finish('Check runner connectivity and retry.'), 35000);
      child.on('message', listener);
      child.send({ id, target, assignment }, (error) => {
        if (error) finish('Runner assignment unavailable.');
      });
    });
  }
  async function assign(source, destination, target) {
    const record = await exchange(source, target);
    await exchange(destination, target, record);
    return { assigned: true };
  }
  return {
    open,
    request,
    api,
    assign,
    close() {
      closed = true;
      for (const child of children) child.kill();
    },
  };
}
