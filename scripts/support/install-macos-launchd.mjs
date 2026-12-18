// Install a per-user polling definition. Keep the review credential outside the checkout.
import { mkdir, writeFile, stat, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.cwd();
const envFile = resolve(process.argv[2] || 'data/support-review.env');
const info = await stat(envFile);
if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid())
  throw Error('Use a private environment file owned by the current user (mode 600).');
const folder = dirname(envFile);
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const output = join(homedir(), 'Library', 'LaunchAgents', 'com.jca.qa-buddy-support-review.plist');
const esc = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const path = [
  join(folder, 'bin'),
  dirname(process.execPath),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
].join(':');
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.jca.qa-buddy-support-review</string>
<key>ProgramArguments</key><array><string>${esc(process.execPath)}</string><string>--env-file=${esc(envFile)}</string><string>${esc(worker)}</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(path)}</string></dict>
<key>WorkingDirectory</key><string>${esc(root)}</string>
<key>StartInterval</key><integer>300</integer><key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${esc(folder)}/review.log</string>
<key>StandardErrorPath</key><string>${esc(folder)}/review-error.log</string>
</dict></plist>\n`;
await mkdir(dirname(output), { recursive: true, mode: 0o700 });
await writeFile(output, xml, { mode: 0o600 });
await chmod(output, 0o600);
console.log('Wrote ' + output);
