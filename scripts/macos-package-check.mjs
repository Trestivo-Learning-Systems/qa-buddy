import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { macosArchive } from '../apps/api/components.mjs';

const zip = join('artifacts/downloads', macosArchive);
const expected = (await readFile(zip + '.sha256', 'utf8')).trim();
assert.equal(
  createHash('sha256')
    .update(await readFile(zip))
    .digest('hex'),
  expected,
);
const folder = await mkdtemp(join(tmpdir(), 'qa-macos-package-'));
try {
  execFileSync('unzip', ['-q', zip, '-d', folder]);
  const root = join(folder, 'qa-buddy-macos-arm64');
  const required = [
    'LICENSE',
    'node/bin/node',
    'qa-buddy-macos-agent',
    'Start Runner.command',
    'Open Dashboard.command',
    'apps/runner/dashboard-client.mjs',
    'apps/runner/team-client.mjs',
    'apps/runner/outbound.mjs',
    'apps/runner/video.mjs',
    'launcher.mjs',
    'apps/runner/server.mjs',
  ];
  for (const name of required) await readFile(join(root, name));
  const output = execFileSync(join(root, 'node/bin/node'), ['launcher.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(output, /runner is ready/);
  const status = JSON.parse(
    execFileSync(join(root, 'qa-buddy-macos-agent'), [], {
      cwd: root,
      input: '{"op":"readiness"}\n',
      encoding: 'utf8',
      timeout: 10000,
    }),
  );
  assert(status.ok && typeof status.accessibility === 'boolean' && typeof status.screenCapture === 'boolean');
  console.log('Verified macOS archive checksum, contents, local runner and permission checks.', status);
  if (process.argv.includes('--desktop')) {
    assert(status.accessibility, 'The desktop test requires Accessibility permission.');
    const app = join(folder, 'QABuddyFixture.app');
    const executable = join(app, 'Contents/MacOS');
    await mkdir(executable, { recursive: true });
    await writeFile(
      join(app, 'Contents/Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundleIdentifier</key><string>local.qabuddy.fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>QA Buddy fixture</string>
</dict></plist>`,
    );
    execFileSync('swiftc', ['tests/desktop/MacFixture.swift', '-o', join(executable, 'Fixture')]);
    const { openSession, runnerReadiness } = await import(
      pathToFileURL(join(root, 'apps/runner/engine.mjs'))
    );
    const target = { kind: 'macos', id: 'fixture', path: app, agent: join(root, 'qa-buddy-macos-agent') };
    const warnings = await runnerReadiness(target);
    assert(!warnings.some((item) => item.includes('Accessibility')));
    const video = process.argv.includes('--video');
    if (video) process.env.PACK_VIDEO_DIR = join(folder, 'video');
    const driver = await openSession(target, { execution: 'visible', video });
    try {
      for (let i = 0; i < 25 && !(await driver.snapshot()).text.includes('Ready for verification'); i++)
        await wait(100);
      await driver.step('see Ready for verification');
      await driver.step('click Verify fixture');
      for (let i = 0; i < 25 && !(await driver.snapshot()).text.includes('Fixture verified'); i++)
        await wait(100);
      await driver.step('see Fixture verified');
      console.log(
        'Packaged Mac agent opened a disposable app, clicked its button and verified the new state.',
      );
    } finally {
      const receipt = await driver.close();
      if (video) {
        assert.equal(receipt.video.state, 'saved');
        assert(receipt.video.frames >= 2);
        execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', receipt.video.path, '-f', 'null', '-']);
        console.log('Decoded native application recording.', receipt.video.frames, 'frames.');
      }
    }
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
