import { requireValid, send } from './http.mjs';
import { randomUUID } from 'node:crypto';
import { db, transaction } from './db.mjs';
import { ingest } from './ingest.mjs';
import { boards } from './ado.mjs';
import { profileAction, restoreProfiles } from './profiles.mjs';
import { authChallenge, promptText } from './mfa.mjs';
import { factors, apps, pending, supervise, record, isRecording } from './sessions.mjs';
import { execute, learn, validatePlan, providers, settings, targets } from './planner.mjs';

const env = process.env;
const ado = boards(env);
const github = env.PACK_GITHUB_REPO;
const jira = env.PACK_JIRA_SITE?.replace(/\/$/, '');
const routes = {
  JSON: 'Local download',
  ADO: ado?.destination ?? null,
  GitHub: github && env.PACK_GITHUB_TOKEN ? github : null,
  Jira:
    jira && env.PACK_JIRA_PROJECT && env.PACK_JIRA_EMAIL && env.PACK_JIRA_TOKEN
      ? env.PACK_JIRA_PROJECT
      : null,
};
const repairReady = Boolean(env.PACK_REPAIR_URL && env.PACK_REPAIR_TOKEN);
const base = new URL(env.PACK_CALLBACK_BASE_URL || `http://127.0.0.1:${env.API_PORT || 4174}`);
requireValid(
  ['http:', 'https:'].includes(base.protocol) &&
    !base.username &&
    !base.password &&
    base.pathname === '/' &&
    !base.search &&
    !base.hash,
  'PACK_CALLBACK_BASE_URL must be an HTTP(S) origin.',
);
const callbackBase = base.origin;
const save = (item, client = db) =>
  client.query(
    `INSERT INTO campaigns(id,state) VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET
  state=excluded.state || jsonb_build_object('receipts',coalesce(campaigns.state->'receipts','{}'::jsonb)),updated_at=now()`,
    [item.id, item],
  );
const all = async () =>
  (await db.query('SELECT state FROM campaigns ORDER BY updated_at DESC')).rows.map((row) => row.state);
export async function recover() {
  const lock = await db.connect();
  const { rows } = await lock.query(
    'SELECT pg_try_advisory_lock(504176,hashtext(current_schema())) AS acquired',
  );
  if (!rows[0].acquired) throw Error('Another JCA QA Buddy API owns this database schema.');
  lock.on('error', () => process.exit(1));
  await restoreProfiles();
  await lock.query(
    `UPDATE campaigns SET state=state || '{"status":"error","error":"Interrupted by restart. Check delivery before starting a new campaign."}'::jsonb WHERE state->>'status' IN ('testing','reporting')`,
  );
}

async function report(item, result) {
  const title = `[JCA QA Buddy] ${item.name} · ${result.failed} failed · round ${result.round}`;
  const body =
    `${item.target}\nCampaign ${item.id} / ${result.runId}\n` +
    `Round ${result.round} · ${result.passed} passed · ${result.failed} failed · ${result.skipped} skipped\n` +
    (result.round > 1 ? `Previous round had ${item.results.at(-2)?.failed} failures.\n` : '') +
    result.failures
      .map((test) =>
        [
          test.project + ' · ' + test.title,
          ...test.steps.map((s, i) => `${i + 1}. ${s.step} [${s.status}, ${s.durationMs} ms]`),
          test.error.message,
        ].join('\n'),
      )
      .join('\n\n');
  if (item.output === 'ADO') {
    requireValid(
      ado && ado.destination === item.destination,
      'Azure DevOps destination changed. Check Connections.',
    );
    result.workItem = await ado.create(title, body);
    return `Azure DevOps ${result.workItem.type} #${result.workItem.id}`;
  }
  if (item.output === 'GitHub') {
    const response = await send(
      `https://api.github.com/repos/${github}/issues`,
      { title, body },
      { authorization: `Bearer ${env.PACK_GITHUB_TOKEN}` },
    );
    return `GitHub #${(await response.json()).number}`;
  }
  const auth = Buffer.from(`${env.PACK_JIRA_EMAIL}:${env.PACK_JIRA_TOKEN}`).toString('base64');
  const fields = {
    project: { key: env.PACK_JIRA_PROJECT },
    issuetype: { name: env.PACK_JIRA_TYPE || 'Bug' },
    summary: title,
    description: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
    },
  };
  const response = await send(`${jira}/rest/api/3/issue`, { fields }, { authorization: `Basic ${auth}` });
  return `Jira ${(await response.json()).key}`;
}

async function run(item) {
  const startedAt = new Date().toISOString();
  try {
    const tests = await execute(item);
    const counts = await ingest({
      project: item.name,
      startedAt,
      tests,
      durationMs: Date.now() - Date.parse(startedAt),
    });
    const result = {
      ...counts,
      startedAt,
      round: item.round,
      failures: tests.filter((test) => test.error),
      delivery: 'JSON saved',
    };
    item.results.push(result);
    item.status = 'reporting';
    await save(item);
    if (counts.failed && item.output !== 'JSON') {
      try {
        result.delivery = await report(item, result);
      } catch (error) {
        result.delivery = `${item.output} delivery failed: ${error.message}`;
      }
      await save(item);
    }
    item.status = !counts.failed
      ? 'passed'
      : item.round < item.limit
        ? 'waiting'
        : item.limit > 1
          ? 'exhausted'
          : 'failed';
    await save(item);
    if (item.repair && item.status === 'waiting') {
      const callback = `${callbackBase}/api/campaigns/${item.id}/ready`;
      try {
        await send(
          env.PACK_REPAIR_URL,
          { campaign: item.id, target: item.target, callback, ...result },
          { authorization: `Bearer ${env.PACK_REPAIR_TOKEN}`, 'idempotency-key': `${item.id}:${item.round}` },
        );
        result.repair = 'Repair requested';
      } catch (error) {
        result.repair = `Repair delivery failed: ${error.message}`;
      }
      await db
        .query(
          `UPDATE campaigns SET state=jsonb_set(state,'{receipts}',coalesce(state->'receipts','{}'::jsonb) || jsonb_build_object($2::text,$3::text)) WHERE id=$1`,
          [item.id, String(result.round), result.repair],
        )
        .catch(console.error);
    }
  } catch (error) {
    item.status = error.authRequired ? 'auth_required' : error.stopped ? 'stopped' : 'error';
    item.error = error.message;
    if (error.authRequired) gateRound(item);
    await save(item);
  }
}

async function read(id, client = db) {
  const row = (await client.query('SELECT state FROM campaigns WHERE id=$1 FOR UPDATE', [id])).rows[0];
  requireValid(row, 'Campaign not found.', 404);
  return row.state;
}

// Each new round needs its own human sign-in. Only this campaign's Verify action
// grants a short-lived clearance. Deployment callbacks cannot supply it.
function gateRound(item, verified = {}) {
  const identities = factors(item.target, item.profiles);
  item.mfaProfiles = identities.map((p) => p.id);
  if (!identities.length) {
    delete item.mfaPending;
    delete item.mfaVerified;
    return;
  }
  if (item.execution === 'unattended' || !item.execution) item.execution = 'visible';
  item.mfaVerified = verified;
  const needed = identities.filter(
    (p) => !Object.hasOwn(verified, p.id) || Date.now() - verified[p.id] >= 600000,
  );
  item.mfaPending = needed.map((p) => p.id);
  item.status = 'auth_required';
  if (needed[0]?.id === 'operator' && item.target === 'app:staff-demo') {
    item.error =
      '2FA demo for operator. Open the runner and choose “Approve demo sign-in”. No real notification is sent.';
    return;
  }
  item.error = needed.length
    ? '2FA required for ' +
      needed[0].id +
      '. ' +
      promptText(needed[0].challenge) +
      ' Verify each listed identity before resuming.'
    : 'Sign-in verified. Resume this round within 10 minutes of verification.';
}

async function verifyRound(id, input) {
  function check(item) {
    requireValid(
      item.status === 'auth_required' &&
        item.round === input.round &&
        item.mfaPending?.includes(input.profile),
      'This identity is no longer awaiting verification for this round.',
      409,
    );
  }
  const item = await read(id);
  check(item);
  requireValid(
    !(await db.query("SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1"))
      .rowCount,
    'Runner busy.',
    409,
  );
  await profileAction('verify', { target: item.target, profile: input.profile });
  return transaction(async (client) => {
    const current = await read(id, client);
    check(current);
    gateRound(current, { ...current.mfaVerified, [input.profile]: Date.now() });
    await save(current, client);
    return current;
  });
}

export async function campaigns(method, path, input, authorization) {
  if (method === 'POST')
    requireValid(input && typeof input === 'object' && !Array.isArray(input), 'Send a JSON object.');
  if (method === 'GET' && path === '/api/studio')
    return {
      providers,
      apps,
      pending: pending(),
      authChallenge: authChallenge(),
      targets,
      routes,
      repairReady,
      callbackBase,
      callbackReady: Boolean(env.PACK_CALLBACK_TOKEN),
      campaigns: await all(),
    };
  if (method === 'POST' && /^\/api\/auth\/(verify|forget|create|site|mfa)$/.test(path)) {
    requireValid(
      !(await db.query("SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1"))
        .rowCount,
      'Runner busy.',
      409,
    );
    return profileAction(path.split('/').at(-1), input);
  }
  if (method === 'POST' && path === '/api/supervise') return supervise(input);
  if (method === 'POST' && /^\/api\/record\/(start|step|stop)$/.test(path)) {
    if (path.endsWith('/start'))
      requireValid(
        !(await db.query("SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1"))
          .rowCount,
        'Runner busy.',
        409,
      );
    return record(path.split('/').at(-1), input);
  }
  if (method === 'POST' && path === '/api/learn') return learn(input);
  if (method === 'POST' && path === '/api/learn/validate')
    return {
      count: validatePlan(input.script, input.mode, input.target, input.profiles).filter(
        (s) => input.mode !== 'standard' || !s.edge,
      ).length,
    };
  const match = path.match(/^\/api\/campaigns\/([a-f0-9-]+)(?:\/(ready|retest|stop|resume|verify))?$/);
  if (method === 'POST' && match?.[2] === 'verify') return verifyRound(match[1], input);
  if (method === 'GET' && match && !match[2]) return read(match[1]);
  requireValid(method === 'POST' && (match?.[2] || path === '/api/campaigns'), 'Unknown route', 404);
  const claimed = await transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(504175)');
    let item;
    if (match) {
      if (match[2] === 'ready')
        requireValid(
          env.PACK_CALLBACK_TOKEN && authorization === `Bearer ${env.PACK_CALLBACK_TOKEN}`,
          'Invalid callback token.',
          401,
        );
      item = await read(match[1], client);
      requireValid(
        input.round === item.round &&
          (item.status === 'auth_required'
            ? ['resume', 'stop'].includes(match[2])
            : item.status === 'waiting' && match[2] !== 'resume'),
        'This round is no longer waiting.',
        409,
      );
      if (match[2] === 'stop') {
        item.status = 'stopped';
        await save(item, client);
        return item;
      }
      requireValid(targets.includes(item.target), 'Target no longer configured.');
      validatePlan(item.script, item.mode, item.target, item.profiles);
      if (match[2] !== 'resume') item.round++;
      delete item.error;
    } else {
      const { name, script, output, limit, repair } = input;
      requireValid(typeof script === 'string', 'Include a scenario plan.');
      requireValid(typeof name === 'string' && name.trim() && name.length <= 80, 'Name the campaign.');
      requireValid(
        Object.hasOwn(routes, output) && routes[output],
        'Configure the reporting destination first.',
      );
      requireValid(Number.isInteger(limit) && limit >= 1 && limit <= 10, 'Choose 1–10 rounds.');
      requireValid(!repair || (repairReady && limit > 1), 'Configure repair and allow retests.');
      item = {
        ...settings(input),
        name,
        script,
        output,
        ...(output === 'ADO' ? { destination: ado.destination } : {}),
        limit,
        repair: Boolean(repair),
        id: randomUUID(),
        round: 1,
        results: [],
      };
    }
    requireValid(
      !(
        await client.query(
          "SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1",
        )
      ).rowCount,
      'Runner busy. Retry after the current run.',
      409,
    );
    requireValid(!isRecording(), 'Finish your active session before starting a campaign.', 409);
    item.status = 'testing';
    gateRound(item, match?.[2] === 'resume' ? item.mfaVerified : undefined);
    if (item.mfaPending?.length === 0) {
      item.status = 'testing';
      delete item.error;
      delete item.mfaVerified;
    }
    await save(item, client);
    return item;
  });
  if (claimed.status === 'testing') void run(claimed).catch(console.error);
  return claimed;
}
