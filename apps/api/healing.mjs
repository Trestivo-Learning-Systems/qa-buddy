import { createHash } from 'node:crypto';
import { db } from './db.mjs';

// A verified library revision binds the target, options, profiles and expanded script.
// Separate the observations by lane, role and scenario within the revision.
export function healingStore(revision) {
  return async (project, scenario) => {
    const key = createHash('sha256')
      .update(JSON.stringify([revision, project, scenario]))
      .digest('hex');
    const { rows } = await db.query('SELECT identities FROM test_identities WHERE scope = $1', [key]);
    const identities = rows[0]?.identities || {};
    return {
      identities,
      async learn(observed) {
        if (!Object.keys(observed).length) return;
        await db.query(
          `INSERT INTO test_identities (scope, identities) VALUES ($1, $2)
           ON CONFLICT (scope) DO UPDATE SET identities = EXCLUDED.identities || test_identities.identities`,
          [key, observed],
        );
      },
    };
  };
}
