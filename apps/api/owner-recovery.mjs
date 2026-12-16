import { createHash, randomBytes } from 'node:crypto';
import { requireValid } from './http.mjs';

const fingerprint = (code) => createHash('sha256').update(code).digest();
const invalid = 'Incorrect or expired recovery code. Run Recover QA Buddy on the host for a new code.';

// Called only by the host console. The database receives the fingerprint, never the code.
// The owner table is deliberately excluded from portable backups.
export async function issueOwnerCode(db, env = process.env) {
  requireValid(!env.PACK_TEAM_FILE, 'Team accounts are managed through the team configuration.', 403);
  const code = randomBytes(16).toString('hex').toUpperCase();
  const result = await db.query(
    `UPDATE local_owner SET recovery_hash=$1, recovery_until=clock_timestamp()+interval '10 minutes'
       WHERE singleton RETURNING username`,
    [fingerprint(code)],
  );
  requireValid(result.rowCount === 1, 'Complete first-run setup before recovering the local owner.', 409);
  return { username: result.rows[0].username, code };
}

// Check before doing expensive password work. Verify again in the UPDATE so a concurrent
// reissue, a second submission or expiry while hashing cannot redeem a stale code.
export async function verifyOwnerCode(db, input) {
  const code = typeof input === 'string' ? input.trim().toUpperCase() : '';
  requireValid(/^[A-F0-9]{32}$/.test(code), invalid, 403);
  const value = fingerprint(code);
  const result = await db.query(
    'SELECT 1 FROM local_owner WHERE singleton AND recovery_hash=$1 AND recovery_until>clock_timestamp()',
    [value],
  );
  requireValid(result.rowCount === 1, invalid, 403);
  return async (salt, digest) => {
    const update = await db.query(
      `UPDATE local_owner SET salt=$1, digest=$2, recovery_hash=NULL, recovery_until=NULL
         WHERE singleton AND recovery_hash=$3 AND recovery_until>clock_timestamp()`,
      [salt, digest, value],
    );
    requireValid(update.rowCount === 1, invalid, 403);
  };
}
