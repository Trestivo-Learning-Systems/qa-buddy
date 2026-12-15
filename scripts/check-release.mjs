// Check the exact committed source before making a distributable archive.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const sha = git('rev-parse', 'HEAD').toString().trim();
if (git('status', '--porcelain', '--untracked-files=no').length)
  throw Error('Commit tracked changes before checking the release.');
const paths = git('ls-tree', '-r', '--name-only', '-z', sha).toString().split('\0').filter(Boolean);
const blocked =
  /(^|\/)(data|auth-state|\.auth|\.ssh|\.env[^/]*|\.npmrc|credentials\.json|storageState\.json|[^/]+\.(?:key|pem|pfx|p12|jks|kdbx|enc|sqlite|db|keychain-db))(\/|$)/i;
const sensitive = /(?:^|_)(?:KEY|PASSWORD|TOKEN|PAT|SECRET|DATABASE_URL|PASSPHRASE)$/;
for (const path of paths) {
  if (path !== '.env.example' && blocked.test(path)) throw Error('Private file in release tree: ' + path);
  const mode = git('ls-tree', sha, '--', path).toString().slice(0, 6);
  if (!['100644', '100755'].includes(mode)) throw Error('Only regular source files are supported.');
  if (path.endsWith('.png')) continue;
  const content = git('show', sha + ':' + path).toString();
  for (const line of content.split('\n')) {
    const assignment = line.match(/^\s*#?\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (assignment && sensitive.test(assignment[1]) && assignment[2] && !assignment[2].startsWith('#'))
      throw Error('Nonempty credential assignment in ' + path + ': ' + assignment[1]);
    if (
      /\b(?:PACK_AUTH_STATE_KEY|PACK_DB_PASSWORD|[A-Z_]+_API_KEY)\s*(?:\|\||\?\?|[:=])\s*['"`][^'"`]+['"`]/.test(
        line,
      )
    )
      throw Error('Literal credential or default in ' + path);
  }
  if (path === 'compose.yaml' && !content.includes('POSTGRES_PASSWORD: ${PACK_DB_PASSWORD:?'))
    throw Error('Compose must require a private PostgreSQL password.');
}
const dir = mkdtempSync(join(tmpdir(), 'qa-buddy-source-'));
try {
  const name = 'qa-buddy-' + sha + '.zip';
  const file = join(dir, name);
  git('archive', '--format=zip', '--prefix=qa-buddy/', '--output=' + file, sha);
  execFileSync('gitleaks', ['dir', '--redact=100', '--no-banner', '--max-archive-depth=2', dir], {
    stdio: 'inherit',
  });
  mkdirSync('artifacts', { recursive: true });
  copyFileSync(file, join('artifacts', name));
  console.log('Checked source archive: artifacts/' + name);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
