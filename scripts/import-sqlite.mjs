import { DatabaseSync } from 'node:sqlite';
import { db, transaction } from '../apps/api/db.mjs';
const source = new DatabaseSync(process.argv[2] || 'data/pack.db', { readOnly: true });
try {
  source.exec('BEGIN');
  await transaction(async (client) => {
    await client.query('LOCK TABLE runs IN EXCLUSIVE MODE');
    if ((await client.query('SELECT 1 FROM runs LIMIT 1')).rowCount)
      throw Error('Import requires an empty runs table.');
    for (const table of ['runs', 'tests', 'attempts', 'artifacts']) {
      const sourceColumns = new Set(
        source
          .prepare('PRAGMA table_info(' + table + ')')
          .all()
          .map((c) => c.name),
      );
      const columns = (await client.query(`SELECT * FROM ${table} LIMIT 0`)).fields
        .map((f) => f.name)
        .filter((c) => sourceColumns.has(c) && (table === 'runs' || c !== 'id'));
      const sql = `INSERT INTO ${table} (${columns}) VALUES (${columns.map((_, i) => '$' + (i + 1))})`;
      for (const row of source.prepare(`SELECT * FROM ${table}`).iterate())
        await client.query(
          sql,
          columns.map((c) => (c === 'duration_ms' ? Math.round(row[c]) : row[c])),
        );
    }
  });
  console.log('Imported JCA QA Buddy history.');
} finally {
  source.close();
  await db.end();
}
