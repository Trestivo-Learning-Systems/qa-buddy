import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishCandidate } from './support/publish-codex.mjs';

const base = 'a'.repeat(40);
const issueId = '00000000-0000-4000-8000-000000000001';
const official = 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'qa-buddy-publish-'));
  await mkdir(join(root, 'artifacts'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ version: '0.2.0-beta.5' }));
  await writeFile(
    join(root, 'package-lock.json'),
    JSON.stringify({ version: '0.2.0-beta.5', packages: { '': { version: '0.2.0-beta.5' } } }),
  );
  await writeFile(join(root, 'README.md'), 'before\n');
  return root;
}

test('publishes only after scoped source, verified CI and checked archive', async (t) => {
  const root = await fixture();
  t.after(async () => (await import('node:fs/promises')).rm(root, { recursive: true, force: true }));
  const calls = [];
  const commit = 'b'.repeat(40);
  let added = false;
  const run = async (command, args) => {
    calls.push([command, args]);
    const key = command + ' ' + args.join(' ');
    if (key.includes('rev-parse --show-toplevel')) return root;
    if (key.includes('symbolic-ref --short HEAD')) return 'main';
    if (key.includes('rev-parse HEAD')) return added ? commit : base;
    if (key.includes('remote get-url')) return official;
    if (key.includes('diff --cached')) return added ? 'README.md\npackage.json\npackage-lock.json' : '';
    if (key.includes('status --porcelain')) return ' M README.md';
    if (key.includes('diff --name-only')) return 'README.md';
    if (key.includes('log --format')) return '';
    if (key.includes('show ' + base + ':scripts/check-release'))
      return (
        'import { writeFileSync } from "node:fs"; writeFileSync("artifacts/qa-buddy-' +
        commit +
        '.zip", "archive");'
      );
    if (key.includes('add --')) {
      added = true;
      return '';
    }
    if (key.includes('commit -m')) return '';
    if (key.includes('push origin')) return '';
    if (key.includes('ls-remote origin refs/heads/main')) return commit + '\trefs/heads/main';
    if (key.includes('ls-remote origin refs/tags/v0.2.0-beta.6')) return commit + '\trefs/tags/v0.2.0-beta.6';
    if (key.includes('run list'))
      return JSON.stringify([
        { name: 'Beta checks', status: 'completed', conclusion: 'success' },
        { name: 'Release safety', status: 'completed', conclusion: 'success' },
      ]);
    if (command === 'node') {
      await writeFile(join(root, 'artifacts', 'qa-buddy-' + commit + '.zip'), 'archive');
      return '';
    }
    if (key.includes('release create')) return '';
    if (key.includes('release view'))
      return JSON.stringify({
        url: 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.6',
        isDraft: false,
        assets: [
          {
            name: 'qa-buddy-' + commit + '.zip',
            digest: 'sha256:0eb3e36bfb24dcd9bb1d1bece1531216b59539a8fde17ee80224af0653c92aa3',
          },
        ],
      });
    return '';
  };
  const result = await publishCandidate({
    cwd: root,
    base,
    issueId,
    allowedPaths: ['README.md'],
    run,
    sleep: async () => {},
  });
  assert.equal(result.version, '0.2.0-beta.6');
  assert.equal(result.commit, commit);
  assert.ok(calls.find(([command, args]) => command === 'gh' && args[0] === 'run'));
  assert.ok(calls.find(([command, args]) => command === 'node' && args.length === 1));
});

test('rejects changes outside the exact Codex scope', async (t) => {
  const root = await fixture();
  t.after(async () => (await import('node:fs/promises')).rm(root, { recursive: true, force: true }));
  const run = async (command, args) => {
    const key = command + ' ' + args.join(' ');
    if (key.includes('rev-parse --show-toplevel')) return root;
    if (key.includes('symbolic-ref')) return 'main';
    if (key.includes('rev-parse HEAD')) return base;
    if (key.includes('remote get-url')) return official;
    if (key.includes('diff --cached')) return '';
    if (key.includes('status --porcelain')) return ' M .github/workflows/e2e.yml';
    if (key.includes('diff --name-only')) return '.github/workflows/e2e.yml';
    return '';
  };
  await assert.rejects(
    publishCandidate({ cwd: root, base, issueId, allowedPaths: ['README.md'], run }),
    /approved issue scope/,
  );
});

test('Windows changes wait for a passing desktop workflow before release', async () => {
  const { waitForChecks } = await import('./support/publish-codex.mjs');
  const check = async (file, outcome) => {
    let polls = 0;
    const run = async () =>
      JSON.stringify([
        ...['Beta checks', 'Release safety'].map((name) => ({
          name,
          conclusion: 'success',
          status: 'completed',
        })),
        ...(++polls > 1 ? [{ name: 'Windows navigation', conclusion: outcome, status: 'completed' }] : []),
      ]);
    await waitForChecks(run, '.', base, Date.now() + 1000, async () => {}, [file]);
    return polls;
  };
  assert.equal(await check('apps/api/navigation.mjs', 'success'), 2);
  assert.equal(await check('apps/runner/engine.mjs', 'success'), 2);
  assert.equal(await check('docs/desktop.md', 'success'), 1);
  await assert.rejects(check('infra/windows/agent/Program.cs', 'failure'), /verification failed/);
});
