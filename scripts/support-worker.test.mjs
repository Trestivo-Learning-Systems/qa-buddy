import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  endpoint,
  localProposal,
  processOne,
  publishRepair,
  repairPlan,
  safeReview,
  validateReport,
} from './support/worker.mjs';

const report = {
  id: '00000000-0000-4000-8000-000000000001',
  lease: 'review_lease_0000000001',
  title: 'Button label is unclear',
  description: 'The dashboard help text needs review.',
  version: '0.2.0-beta.4',
};

test('support worker stores evidence privately and resolves it for human review', async (t) => {
  const inbox = await mkdtemp(join(tmpdir(), 'qa-buddy-support-'));
  t.after(() => rm(inbox, { recursive: true, force: true }));
  const calls = [];
  const result = await processOne(
    {
      QA_BUDDY_SUPPORT_URL: 'https://support.example/',
      QA_BUDDY_REVIEW_TOKEN: 'x'.repeat(24),
      QA_BUDDY_SUPPORT_INBOX: inbox,
    },
    async (origin, path, token, body) => {
      calls.push([path, body]);
      return path === '/claim' ? { report } : { ok: true };
    },
  );
  assert.equal(result.claimed, true);
  assert.equal(result.status, 'needs-review');
  assert.deepEqual(calls, [
    ['/claim', {}],
    ['/resolve', { id: report.id, lease: report.lease, status: 'needs-review' }],
  ]);
  const saved = JSON.parse(await readFile(join(inbox, report.id + '.json'), 'utf8'));
  assert.equal(saved.description, report.description);
  assert.match(saved.fingerprint, /^[a-f0-9]{64}$/);
});

test('automatic repair plan is limited to one approved spelling in a known document', () => {
  const files = new Map([['apps/dashboard/guide.html', 'A single occurence is visible.']]);
  assert.deepEqual(
    repairPlan(
      { title: 'anything', description: 'apps/dashboard/guide.html: occurence -> occurrence' },
      files,
    ),
    {
      file: 'apps/dashboard/guide.html',
      from: 'occurence',
      to: 'occurrence',
      reason: 'Unique approved spelling correction',
    },
  );
  assert.equal(
    repairPlan(
      { title: 'Documentation: spelling', description: 'package.json: occurence -> occurrence' },
      files,
    ),
    null,
  );
  assert.equal(
    repairPlan(
      { title: 'Documentation: spelling', description: 'docs/guide.html: occurence -> arbitrary' },
      files,
    ),
    null,
  );
});

test('publication sequence uses an isolated worktree and only returns a verified release URL', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-buddy-publish-'));
  await mkdir(join(root, 'output'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const release = await publishRepair(
    { file: 'docs/guide.html', from: 'occurence', to: 'occurrence' },
    {
      cwd: root,
      run: async (command, args, cwd) => {
        calls.push([command, args]);
        if (args[0] === 'remote') return 'https://github.com/Trestivo-Learning-Systems/qa-buddy.git';
        if (args[0] === 'ls-remote') return 'b'.repeat(40);
        if (args.join(' ') === 'status --porcelain') return '';
        if (args.join(' ') === 'rev-parse --show-toplevel') return root;
        if (args.join(' ') === 'rev-parse origin/main') return 'a'.repeat(40);
        if (args[0] === 'worktree' && args[1] === 'add') {
          await mkdir(join(args[3], 'docs'), { recursive: true });
          await writeFile(join(args[3], 'docs/guide.html'), 'occurence');
          return '';
        }
        if (command === 'node') return '0.2.0-beta.4';
        if (command === 'gh' && args[1] === 'view' && args.includes('assets'))
          return 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
        if (command === 'gh' && args[1] === 'view')
          return 'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.5';
        if (command === 'git' && args.join(' ') === 'rev-parse HEAD') return 'b'.repeat(40);
        if (command === 'npm' && args.join(' ') === 'run release:check') {
          await mkdir(join(cwd, 'artifacts'), { recursive: true });
          await writeFile(join(cwd, 'artifacts', 'qa-buddy-' + 'b'.repeat(40) + '.zip'), '');
          return '';
        }
        return '';
      },
    },
  );
  assert.equal(
    release.url,
    'https://github.com/Trestivo-Learning-Systems/qa-buddy/releases/tag/v0.2.0-beta.5',
  );
  assert.ok(calls.some(([command, args]) => command === 'npm' && args.join(' ') === 'run test:unit'));
  assert.ok(
    calls.some(([command, args]) => command === 'gh' && args[0] === 'release' && args[1] === 'create'),
  );
});

test('support worker rejects unsafe endpoints and malformed captures', () => {
  assert.throws(() => endpoint('http://support.example/'), /HTTPS/);
  assert.equal(endpoint('https://support.example/api/qa-buddy').pathname, '/api/qa-buddy/');
  assert.throws(() => validateReport({ report: { ...report, lease: 'short' } }), /invalid/);
  assert.throws(
    () => validateReport({ report: { ...report, capture: 'data:text/plain;base64,eA==' } }),
    /invalid/,
  );
  assert.throws(
    () => validateReport({ report: { ...report, capture: 'data:image/png;base64,%%%%' } }),
    /invalid/,
  );
  assert.match(safeReview({ ...report, description: 'Use this password' }).reason, /Sensitive/);
});

test('local proposal is advisory, local-only and cannot select files', async () => {
  const proposal = await localProposal(
    report,
    { QA_BUDDY_SUPPORT_LOCAL_MODEL: 'http://127.0.0.1:11434/api/generate' },
    async () =>
      new Response(
        JSON.stringify({
          response: JSON.stringify({ summary: 'Clarify the help text.', suggestedFiles: [] }),
        }),
        { status: 200 },
      ),
  );
  assert.deepEqual(proposal, { summary: 'Clarify the help text.', suggestedFiles: [] });
  await assert.rejects(
    localProposal(report, { QA_BUDDY_SUPPORT_LOCAL_MODEL: 'https://model.example/' }),
    /local HTTP/,
  );
});

test('navigation repair requires a uniquely matching existing destination and relevant report', () => {
  const html = '<a href="#Reports">Reports</a><section id="reports" hidden></section>';
  const plan = (text, description = 'Reports link is broken') =>
    repairPlan({ title: 'Navigation', description }, new Map([['apps/dashboard/index.html', text]]));
  assert.equal(plan(html).to, '<a href="#reports"');
  assert.equal(plan(html.replace('Reports', 'reports')), null);
  assert.equal(plan(html + '<section id="reports">'), null);
  assert.equal(plan(html, 'Desktop link is broken'), null);
  assert.equal(plan(html, 'Reports link security issue'), null);
});
