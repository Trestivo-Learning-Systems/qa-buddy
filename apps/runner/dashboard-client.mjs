import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { chooseServer } from './team-client.mjs';

export const certificateFlag = (certificate) => '--ignore-certificate-errors-spki-list=' + certificate.spki;

async function browserPath() {
  const candidates = [
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((base) => [
        join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  const installed = candidates.find((file) => existsSync(file));
  if (installed) return installed;
  const chromium = await import('playwright').then((pw) => pw.chromium.executablePath()).catch(() => null);
  if (!chromium || !existsSync(chromium))
    throw Error('Install Chrome or Edge to use the isolated test browser.');
  return chromium;
}

async function openDashboard() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const { origin, certificate } = await chooseServer(prompt).finally(() => prompt.close());
  if (!certificate) {
    const [cmd, ...args] =
      process.platform === 'darwin'
        ? ['open']
        : process.platform === 'win32'
          ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
          : ['xdg-open'];
    const child = spawn(cmd, [...args, origin], { stdio: 'ignore' });
    if ((await once(child, 'exit'))[0] !== 0) throw Error('Open the team URL in your browser.');
    return;
  }
  const chrome = await browserPath();
  const profile = await mkdtemp(join(tmpdir(), 'qa-buddy-test-client-'));
  try {
    console.log('Opening a temporary test profile. Close the browser to end the exception.');
    const child = spawn(
      chrome,
      [
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        certificateFlag(certificate),
        '--app=' + origin,
      ],
      { stdio: 'ignore' },
    );
    if ((await once(child, 'exit'))[0] !== 0) throw Error('Test browser could not start.');
  } finally {
    await rm(profile, { force: true, recursive: true, maxRetries: 4 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  openDashboard().catch((error) => {
    console.error('Could not open QA Buddy:', error.message);
    process.exitCode = 1;
  });
}
