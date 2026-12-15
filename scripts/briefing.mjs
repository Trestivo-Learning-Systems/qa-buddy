import { writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { briefing } from '../apps/dashboard/exports.js';
import { report } from '../apps/api/reports.mjs';
import { db } from '../apps/api/db.mjs';
const env = process.env;
try {
  const params = new URLSearchParams({
    days: env.PACK_REPORT_DAYS || '7',
    project: env.PACK_REPORT_PROJECT || '',
    target: env.PACK_REPORT_TARGET || '',
  });
  const data = await report(params);
  const now = new Date();
  const file = 'data/briefings/quality-' + now.toISOString().replace(/[:.]/g, '-') + '.html';
  await mkdir('data/briefings', { recursive: true, mode: 0o700 });
  await writeFile(file, briefing(data, now), { flag: 'wx', mode: 0o600 });
  console.log('Private briefing written to ' + file);
  if (process.argv.includes('--mail')) {
    const destination = env.PACK_REPORT_EMAIL;
    if (!destination || !/^[a-z0-9][a-z0-9_.+-]*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(destination))
      throw Error('Configure one PACK_REPORT_EMAIL address.');
    const summary = data.summary;
    // Only counts leave the host. Keep all scenario and application text private.
    const text =
      [
        'To: ' + destination,
        'Subject: QA Buddy quality summary · ' + now.toISOString().slice(0, 10),
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Reporting period in days: ' + data.filters.days,
        summary.runs +
          ' runs, ' +
          summary.passed +
          ' passed, ' +
          summary.failed +
          ' failed, ' +
          summary.skipped +
          ' skipped.',
        'Pass rate: ' + (summary.pass_rate == null ? 'No scored results' : summary.pass_rate + '%'),
        'Flaky passes: ' + summary.flaky,
        'Open QA Buddy on the runner for details.',
      ].join('\n') + '\n';
    const child = spawnSync('/usr/sbin/sendmail', ['-i', '--', destination], {
      input: text,
      timeout: 30000,
      env: { PATH: '/usr/bin:/usr/sbin:/bin' },
    });
    if (child.error || child.status !== 0)
      throw Error('Local mail submission failed. Check sendmail. The HTML briefing was saved.');
    console.log('Aggregate counts submitted to the local mail service.');
  }
} finally {
  await db.end();
}
