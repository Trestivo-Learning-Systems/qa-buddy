import { isDeepStrictEqual } from 'node:util';
import { db } from './db.mjs';
import { requireValid } from './http.mjs';
import { settings, verifyTabPlan } from './planner.mjs';
import { expand } from '../dashboard/library.js';

export async function saveTest(input, client = db, { createOnly = false } = {}) {
  const { script, data = {} } = input;
  const name = typeof input.name === 'string' && input.name.trim();
  requireValid(name && name.length <= 80, 'Name the test using up to 80 characters.');
  requireValid(
    typeof script === 'string' && script.length <= 12000,
    'Supply a script up to 12,000 characters.',
  );
  let resolved;
  try {
    resolved = expand(script, data);
  } catch (error) {
    requireValid(false, error.message);
  }
  await verifyTabPlan(input.target, resolved, input.mode);
  const plan = settings({ ...input, script: resolved, agent: 'Local', source: 'docs' });
  // Serialize concurrent saves for this target and name. Earlier revisions stay immutable.
  const result = await client.query(
    `
    INSERT INTO test_library (target, name, revisions)
    VALUES ($1, $2, jsonb_build_array($3::jsonb))
    ON CONFLICT (target, name) ${createOnly ? 'DO NOTHING' :
      'DO UPDATE SET revisions = test_library.revisions || EXCLUDED.revisions'}
    RETURNING id, jsonb_array_length(revisions) AS revision`,
    [plan.target, name, JSON.stringify({ ...plan, script, data, saved: new Date() })],
  );
  return result.rows[0];
}

export async function listTests() {
  const { rows } = await db.query('SELECT id, name, revisions FROM test_library ORDER BY name, target');
  return rows.flatMap(({ id, name, revisions }) =>
    revisions.map((item, index) => ({ ...item, id, name, revision: index + 1 })).reverse(),
  );
}

// Link only an exact replay. Edited copies still get an independent campaign fingerprint.
export async function replayId(client, reference, plan, script) {
  const { id, revision } = reference;
  requireValid(
    typeof id === 'string' &&
      /^\d{1,18}$/.test(id) &&
      Number.isInteger(revision) &&
      revision > 0 &&
      revision <= 2147483647,
    'Invalid test revision.',
  );
  const { rows } = await client.query(
    'SELECT revisions -> $2::integer AS test FROM test_library WHERE id = $1 AND target = $3',
    [id, revision - 1, plan.target],
  );
  const test = rows[0]?.test;
  requireValid(test, 'Saved test revision unavailable. Reopen the library.');
  const { data, script: template, saved, ...conditions } = test;
  return expand(template, data) === script && isDeepStrictEqual(conditions, plan)
    ? `library-${id}-v${revision}`
    : null;
}
