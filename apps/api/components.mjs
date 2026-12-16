import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { runnerDownload } from './runner-download.mjs';

export { macosArchive } from './runner-download.mjs';
let installing;

const run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 300000, maxBuffer: 4096, ...options }, (error, stdout) =>
      resolve(error ? null : String(stdout).trim()),
    );
  });

export async function componentDiagnostics() {
  let chromium = false;
  try {
    const { chromium: browser } = await import('playwright');
    chromium = existsSync(browser.executablePath());
  } catch {
    // The API may be running from a native-only package.
  }
  const tesseract = Boolean(await run('tesseract', ['--version']));
  return { chromium, tesseract, installing: Boolean(installing) };
}

export async function installComponent(input, member) {
  if (member?.role !== 'manager')
    throw Object.assign(Error('A manager is required to install components.'), { status: 403 });
  if (input?.component !== 'chromium')
    throw Object.assign(Error('Only the fixed Chromium component can be installed here.'), { status: 400 });
  if (installing) throw Object.assign(Error('Chromium installation is already running.'), { status: 409 });
  const cli = 'node_modules/@playwright/test/cli.js';
  if (!existsSync(cli))
    throw Object.assign(Error('Playwright is not installed in this QA Buddy directory.'), { status: 503 });
  installing = run(process.execPath, [cli, 'install', 'chromium']).finally(() => (installing = undefined));
  await installing;
  const diagnostic = await componentDiagnostics();
  if (!diagnostic.chromium)
    throw Object.assign(Error('Chromium installation did not complete.'), { status: 502 });
  return diagnostic;
}

export async function components(req, res, path, member, json, root) {
  const match = path.match(/^\/api\/downloads\/(macos|windows)(\.zip)?$/);
  if (path !== '/api/components' && !match) return false;
  if (req.method !== 'GET') json(res, 405, { error: 'GET required.' });
  else if (!match) json(res, 200, await componentDiagnostics());
  else {
    const [, platform, download] = match;
    const info = await runnerDownload(platform, res, Boolean(download), root);
    if (!info) json(res, 404, { error: 'Runner package missing or checksum invalid.' });
    else if (!download) json(res, 200, info);
  }
  return true;
}
