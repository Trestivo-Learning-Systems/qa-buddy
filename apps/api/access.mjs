import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { requireValid } from './http.mjs';

export function readTeam(file = process.env.PACK_TEAM_FILE) {
  if (!file) return null;
  const team = JSON.parse(readFileSync(file, 'utf8'));
  requireValid(
    Array.isArray(team) &&
      team.some((m) => m.role === 'manager') &&
      new Set(team.map((m) => m.name)).size === team.length &&
      team.every(
        (m) =>
          typeof m.name === 'string' &&
          /^[a-zA-Z0-9_.-]{1,80}$/.test(m.name) &&
          ['manager', 'tester', 'viewer'].includes(m.role) &&
          /^PACK_MEMBER_[A-Z0-9_]+$/.test(m.tokenEnv) &&
          process.env[m.tokenEnv]?.length >= 24,
      ),
    'Provide unique members, a manager and PACK_MEMBER_* secrets of at least 24 characters.',
  );
  return team;
}
export function authenticateMember(team, header) {
  if (!team) return { role: 'manager', name: null };
  for (const member of team) {
    const expected = Buffer.from(
      'Basic ' + Buffer.from(member.name + ':' + process.env[member.tokenEnv]).toString('base64'),
    );
    const value = Buffer.from(header || '');
    if (value.length === expected.length && timingSafeEqual(value, expected))
      return { name: member.name, role: member.role };
  }
  requireValid(false, 'Team sign-in required.', 401);
}
export function authorize(member, method, path, input = {}) {
  if (member.role === 'manager' || method === 'GET') return;
  if (path === '/api/intelligence' && (input.action ?? 'report') === 'report') return;
  requireValid(member.role === 'tester', 'A tester or manager is required.', 403);
  requireValid(
    !/^\/api\/campaigns\/[^/]+\/(retest|reconcile|resume|verify)$/.test(path) &&
      !path.startsWith('/api/auth/') &&
      !path.endsWith('/approve') &&
      !path.endsWith('/exception') &&
      !(
        path === '/api/intelligence' && ['rule', 'retire', 'revoke', 'publish', 'sync', 'retireScan'].includes(input.action)
      ) &&
      !(path === '/api/supervise' && input.remember) &&
      !(path === '/api/campaigns' && (input.output !== 'JSON' || input.repair)),
    'Only managers can change approvals, connections or publishing.',
    403,
  );
}
