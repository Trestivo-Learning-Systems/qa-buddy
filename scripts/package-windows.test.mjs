import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { copyWindowsAgentSources } from './windows-agent-sources.mjs';

test('portable publish receives the complete desktop agent and only build inputs', async (t) => {
  const dir = await mkdtemp('.windows-publish-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await copyWindowsAgentSources(dir);

  const source = 'infra/windows/agent';
  const expected = (await readdir(source)).filter((name) => name.endsWith('.cs'));
  expected.push('QABuddy.DesktopAgent.csproj');
  const files = await readdir(dir);
  assert.ok(files.includes('GracefulClose.cs'));
  assert.deepEqual(files.sort(), expected.sort());
  for (const name of expected)
    assert.deepEqual(await readFile(join(dir, name)), await readFile(join(source, name)));
});
