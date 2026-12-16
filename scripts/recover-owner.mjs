// Local console only. There is no web or remote command for issuing a code.
import { createInterface } from 'node:readline/promises';
import pg from 'pg';
import { issueOwnerCode } from '../apps/api/owner-recovery.mjs';

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('Use Recover QA Buddy from a private, interactive terminal on the host.');
  if (process.env.PACK_TEAM_FILE) throw Error('Team access is managed through your team configuration.');
  if (!(process.env.DATABASE_URL || process.env.PACK_DB_PASSWORD))
    throw Error('Start QA Buddy and complete local setup before recovering an account.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  const db = new pg.Client({
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
    ...(process.env.DATABASE_URL
      ? { connectionString: process.env.DATABASE_URL }
      : {
          host: '127.0.0.1',
          port: 55475,
          user: 'pack',
          database: 'pack',
          password: process.env.PACK_DB_PASSWORD,
        }),
  });
  try {
    console.log('Generate a private one-time code for the local owner. This replaces any unused code.');
    if ((await prompt.question('Type RECOVER to continue, or press Enter to cancel. ')) !== 'RECOVER')
      return console.log('Cancelled.');
    let ticket;
    try {
      await db.connect();
      ticket = await issueOwnerCode(db);
    } catch (error) {
      if (error.status === 409) throw error;
      throw Error('Could not issue a code. Start this installation and check its database connection.');
    } finally {
      await db.end().catch(() => {});
    }
    console.log('Local owner', ticket.username);
    console.log('In QA Buddy choose Forgot your password? and enter this code within ten minutes.');
    console.log(ticket.code);
    console.log('Keep this code private. After resetting, sign in with the same username.');
    await prompt.question('Press Enter to close this prompt. ');
  } finally {
    prompt.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
