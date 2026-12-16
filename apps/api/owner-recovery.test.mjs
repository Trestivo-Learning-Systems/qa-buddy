import test from 'node:test';
import assert from 'node:assert/strict';
import { issueOwnerCode, verifyOwnerCode } from './owner-recovery.mjs';

test('only an activated local owner can receive a host recovery code', async () => {
  await assert.rejects(issueOwnerCode(null, { PACK_TEAM_FILE: 'team.json' }), { status: 403 });
  await assert.rejects(issueOwnerCode({ query: async () => ({ rowCount: 0 }) }, {}), { status: 409 });
});

test('codes are stored as digests and concurrent redemption can only succeed once', async () => {
  let fingerprint;
  const db = {
    async query(sql, args) {
      if (sql.includes('RETURNING username')) {
        [fingerprint] = args;
        return { rowCount: 1, rows: [{ username: 'operator' }] };
      }
      assert.match(sql, /recovery_until>clock_timestamp\(\)/);
      if (!fingerprint?.equals(args.at(-1))) return { rowCount: 0 };
      if (sql.startsWith('UPDATE')) fingerprint = null;
      return { rowCount: 1 };
    },
  };
  const { code } = await issueOwnerCode(db, {});
  assert.match(code, /^[A-F0-9]{32}$/);
  assert.equal(fingerprint.length, 32);
  assert(!fingerprint.equals(Buffer.from(code)));
  await assert.rejects(verifyOwnerCode(db, code.slice(1)), { status: 403 });
  const first = await verifyOwnerCode(db, code);
  const second = await verifyOwnerCode(db, code.toLowerCase());
  await first('salt', 'digest');
  await assert.rejects(second('salt', 'digest'), { status: 403 });
  await assert.rejects(verifyOwnerCode(db, code), { status: 403 });
});
