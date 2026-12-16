import { readFileSync } from 'node:fs';
import pg from 'pg';
import { requireValid } from './http.mjs';

const validName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
export function loadOutcomes(path = process.env.PACK_OUTCOMES_FILE) {
  if (!path) return [];
  const rules = JSON.parse(readFileSync(path, 'utf8'));
  requireValid(Array.isArray(rules), 'Expected an array of outcome checks.');
  const seen = new Set();
  for (const r of rules) {
    requireValid(
      typeof r.target === 'string' &&
        r.target &&
        typeof r.name === 'string' &&
        validName.test(r.name) &&
        !seen.has(JSON.stringify([r.target, r.name])),
      'Outcome checks require a target and unique name.',
    );
    seen.add(JSON.stringify([r.target, r.name]));
    const secret = (key) =>
      typeof key === 'string' && /^PACK_OUTCOME_[A-Z0-9_]+$/.test(key) && process.env[key];
    if (r.type === 'postgres') {
      requireValid(
        secret(r.connectionEnv) &&
          typeof r.query === 'string' &&
          /^select\s/i.test(r.query) &&
          /\$1\b/.test(r.query) &&
          !r.query.includes(';'),
        'Configure a read-only parameterized outcome query.',
      );
    } else {
      requireValid(r.type === 'api' && typeof r.url === 'string', 'Choose postgres or api.');
      const url = new URL(r.url);
      requireValid(
        (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          (!r.tokenEnv || secret(r.tokenEnv)) &&
          typeof r.field === 'string' &&
          validName.test(r.field) &&
          ['number', 'boolean', 'string'].includes(typeof r.equals),
        'Use a fixed HTTPS outcome endpoint, response field and expected value.',
      );
    }
  }
  return rules;
}

async function database(rule, reference) {
  const client = new pg.Client({
    connectionString: process.env[rule.connectionEnv],
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6500,
  });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const { rows } = await client.query({ text: rule.query, values: [reference], queryMode: 'extended' });
    return rows.length === 1 && rows[0].ok === true;
  } finally {
    await client.end(); // Closing the connection also rolls back the read-only transaction.
  }
}
async function endpoint(rule, reference) {
  const url = new URL(rule.url);
  url.searchParams.set('reference', reference);
  const headers = rule.tokenEnv ? { authorization: 'Bearer ' + process.env[rule.tokenEnv] } : {};
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Error();
  const data = await response.json();
  return data && Object.hasOwn(data, rule.field) && data[rule.field] === rule.equals;
}
export async function checkOutcome(rules, target, step) {
  const [, name, reference] = step.split(' ');
  const rule = rules.find((r) => r.target === target && r.name === name);
  requireValid(
    rule && validName.test(reference || '') && step === 'outcome ' + name + ' ' + reference,
    'Select an approved outcome and synthetic reference.',
  );
  let passed;
  try {
    passed = await (rule.type === 'postgres' ? database : endpoint)(rule, reference);
  } catch {
    throw Error('Outcome adapter unavailable. Check the approved connection.');
  }
  if (!passed) throw Error('Business outcome did not match the approved expectation.');
}
