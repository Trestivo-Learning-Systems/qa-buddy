import { exitMigration, hasExitStep } from '../runner/step-syntax.mjs';
import {videoPolicy} from './video-policy.mjs';
import { previewWindowsMap } from './intelligence.mjs';
import { visionDestination,visionRouteLabel } from './screen-advice.mjs';
import { interventionLog, logEvent } from './interventions.mjs';
import { healingStore } from './healing.mjs';
import { replayId } from './library.mjs';
import { requireValid, send } from './http.mjs';
import { randomUUID } from 'node:crypto';
import { claimCampaign, deliveryResultIndex } from './campaign-claim.mjs';
import { db, transaction } from './db.mjs';
import { ingestNormalized } from './ingest.mjs';
import { boards } from './ado.mjs';
import { profileAction, restoreProfiles } from './profiles.mjs';
import { authChallenge, promptText } from './mfa.mjs';
import { demo, factors, apps, pending, decisions, runnerKey, supervise, record, isRecording } from './sessions.mjs';
import { validateExitRegistration, verifyTabPlan, executePlan, learn, validatePlan, providers, settings, targets } from './planner.mjs';
import {
  activeExceptions,
  evaluateRelease,
  planFingerprint,
  recordException,
  releaseSettings,
  validateDeployment,
} from './release.mjs';
import { verifyKnowledge } from './knowledge.mjs';
import { fixturePolicy, fixtureReady, withCampaignFixture } from './fixtures.mjs';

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

function trackerDestination(output) {
  return output === 'Jira' ? `${jira}/${env.PACK_JIRA_PROJECT}` : routes[output];
}
async function report(item, result) {
  if (item.trackerDestination)
    requireValid(
      item.trackerDestination === trackerDestination(item.output),
      'Tracker destination changed. Review Connections.',
      409,
    );
  const title = `[JCA QA Buddy] ${item.name} · ${result.failed} failed · round ${result.round}`;
  const body =
    `${item.target}\nCampaign ${item.id} / ${result.runId}\n` +
    `Round ${result.round} · ${result.passed} passed · ${result.failed} failed · ${result.skipped} skipped\n` +
    (result.round > 1 ? `Previous round had ${item.results.findLast(entry => entry.round === result.round - 1)?.failed} failures.\n` : '') +
    (result.release?.provenance?.build
      ? `Build ${result.release.provenance.build} · ${result.release.provenance.environment} · ${result.release.provenance.commit || 'no commit recorded'}\n`
      : '') +
    (result.release?.underlying
      ? `Release decision · ${result.release.underlying} · ${result.release.reason}\n`
      : '') +
    (result.healed?.length
      ? `Auto-healed ${result.healed.length} step(s) using saved control identities.\n`
      : '') +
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
    result.workItem =
      item.issue?.provider === 'ADO' ? await ado.append(item.issue.id, body) : await ado.create(title, body);
    item.issue = { provider: 'ADO', ...result.workItem };
    return `Azure DevOps ${result.workItem.type} #${result.workItem.id}`;
  }
  if (item.output === 'GitHub') {
    const existing = item.issue?.provider === 'GitHub' ? item.issue.number : null;
    const response = await send(
      `https://api.github.com/repos/${github}/issues${existing ? `/${existing}/comments` : ''}`,
      existing ? { body } : { title, body },
      { authorization: `Bearer ${env.PACK_GITHUB_TOKEN}` },
    );
    const payload = await response.json();
    item.issue ??= { provider: 'GitHub', number: existing || payload.number };
    result.workItem = item.issue;
    return `GitHub #${item.issue.number}`;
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
  const existing = item.issue?.provider === 'Jira' ? item.issue.key : null;
  const response = await send(
    existing
      ? `${jira}/rest/api/3/issue/${encodeURIComponent(existing)}/comment`
      : `${jira}/rest/api/3/issue`,
    existing
      ? {
          body: {
            type: 'doc',
            version: 1,
            content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
          },
        }
      : { fields },
    { authorization: `Basic ${auth}` },
  );
  const payload = await response.json();
  item.issue ??= { provider: 'Jira', key: existing || payload.key };
  result.workItem = item.issue;
  return `Jira ${item.issue.key}`;
}

function deliveryEntry(item, result) {
  item.deliveries ??= [];
  const key = `${result.round}:${item.issue?.provider || item.output}:${item.issue?.id || item.issue?.key || item.issue?.number || 'new'}`;
  let entry = item.deliveries.find((value) => value.key === key && value.status !== 'sent');
  if (!entry) {
    entry = {
      key,
      round: result.round,
      output: item.output,
      status: 'pending',
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    item.deliveries.push(entry);
  }
  return entry;
}

async function deliver(item, result) {
  const entry = deliveryEntry(item, result);
  entry.runId = result.runId;
  entry.attempts++;
  entry.attemptedAt = new Date().toISOString();
  entry.status = 'pending';
  await save(item);
  try {
    const receipt = await report(item, result);
    entry.status = 'sent';
    entry.receipt = receipt;
    entry.sentAt = new Date().toISOString();
    delete entry.error;
    await save(item);
    return receipt;
  } catch (error) {
    entry.status = 'error';
    entry.error = String(error.message || 'Delivery failed.').slice(0, 500);
    await save(item);
    throw error;
  }
}

// Only the executing worker may stop a protected launch. Keep the runner
// reserved until the normal evidence and cleanup paths have finished.
const activeExits = new Map();

async function executeRound(item, plan, healing, signal) {
  return executePlan({ ...plan, healing, memory: interventionLog(item) }, item.exitProgress, signal);
}

async function run(item) {
  const startedAt = new Date().toISOString();
  // A managed fixture can take time to provision.  Register the stop handle
  // before setup begins so cancellation is accepted throughout setup, execution
  // and cleanup.  The signal is checked immediately before runner dispatch.
  const controller = hasExitStep(item.script) ? new AbortController() : undefined;
  if (controller) activeExits.set(item.id, { round: item.round, controller });
  try {
    const healing = item.autoHeal ? healingStore(item.release.planId) : undefined;
    const carried = item.exitProgress?.completed.length ?? 0;
    const { tests, scenarios, interruption: planInterruption, progress } = await withCampaignFixture(
      item,
      (plan) => {
        controller?.signal.throwIfAborted();
        return executeRound(item, plan, healing, controller?.signal);
      },
      send,
      save,
    );
    let interruption = planInterruption;
    if (interruption?.authRequired) {
      // The final test records the failed launch. It needs fresh consent on resume.
      item.exitProgress = progress;
    } else delete item.exitProgress;
    // Declining the first pending row after resume produced no new execution.
    if (interruption && tests.length === carried) throw interruption;
    const counts = await ingestNormalized({
      project: item.name,
      startedAt,
      // History records executions. The round summary below includes prior approvals.
      tests: tests.slice(carried),
      durationMs: Date.now() - Date.parse(startedAt),
      metadata: {
        environment: item.release?.environment ?? null,
        build: item.release?.deployment?.build ?? item.release?.build ?? null,
        commit: item.release?.deployment?.commit ?? item.release?.commit ?? null,
        planId: item.release?.planId ?? null,
        planVersion: item.release?.planVersion ?? null,
      },
    }, { interrupted: Boolean(interruption) });
    const result = {
      ...counts,
      ...(interruption ? { interrupted: true } : {}),
      ...(carried ? { carried, passed: counts.passed + carried, total: counts.total + carried } : {}),
      ...(item.fixtureReceipt ? { fixtureReceipt: { ...item.fixtureReceipt } } : {}),
      startedAt,
      round: item.round,
      healed: tests.flatMap((test) =>
        test.steps
          .filter((step) => step.healed)
          .map(({ step, replacement }) => ({ project: test.project, title: test.title, step, replacement })),
      ),
      failures: tests.filter((test) => test.error),
      tests: tests.map(({ title, project, quality, video }) => ({ title, project, quality,video })),
      delivery: 'JSON saved',
    };
    item.release ??= {
      verified: false,
      gates: { maxFailures: 0, requireVerifiedBuild: true, maxDurationMs: null },
    };
    try {
      await logEvent(item.target, 'completed', {
        campaign: item.id,
        round: item.round,
        run: counts.runId,
        passed: counts.passed,
        failed: counts.failed,
      });
    } catch (cause) {
      if (!scenarios[0]?.steps[0]?.startsWith('verified-exit ')) throw cause;
      const warning = 'Could not log campaign completion.';
      if (interruption) interruption.message += ' ' + warning;
      else interruption = Error(warning);
      result.interrupted = true;
      // Ingestion precedes completion logging so completed rows remain
      // available after an observability outage.  Reconcile its status before
      // surfacing the interruption, otherwise the stored run falsely appears
      // passed while this campaign is blocked for review.
      await db.query(
        "UPDATE runs SET status='incomplete', metadata=metadata || '{\"interrupted\":true}'::jsonb WHERE id=$1 AND status='passed'",
        [counts.runId],
      );
    }
    result.release = evaluateRelease(item, tests, scenarios, interruption, result.runId);
    result.release.provenance = item.release.deployment || {
      environment: item.release.environment,
      build: item.release.build,
      commit: item.release.commit,
      verified: item.release.verified,
    };
    if (result.healed.length && !counts.failed && !counts.skipped && tests.length === 1) {
      try {
        const { proposeRecovery } = await import('./project-learning.mjs');
        result.proposal = await proposeRecovery(item, tests[0], counts.runId);
      } catch {
        result.proposalError = 'Unable to prepare a revision. Review the recovered steps.';
      }
    }
    item.results.push(result);
    // Persist partial coverage before entering the authentication or stop gate.
    if (interruption) throw interruption;
    item.status = 'reporting';
    await save(item);
    if (counts.failed && item.deliveries?.some((entry) => entry.status !== 'sent') && !item.issue) {
      result.delivery = 'Check the earlier tracker delivery before creating another issue.';
    } else if (counts.failed && item.output !== 'JSON') {
      try {
        result.delivery = await deliver(item, result);
      } catch (error) {
        result.delivery = `${item.output} delivery failed: ${error.message}`;
      }
      await save(item);
    }
    if (item.issue && !counts.failed && item.output !== 'JSON') {
      try {
        result.delivery = await deliver(item, result);
      } catch (error) {
        result.delivery = `${item.output} delivery reconciliation failed: ${error.message}`;
      }
    }
    item.status =
      !counts.total || counts.skipped === counts.total
        ? 'error'
        : !counts.failed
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
        const repairResult = {
          runId: result.runId,
          round: result.round,
          passed: result.passed,
          failed: result.failed,
          skipped: result.skipped,
          release: result.release,
          workItem: result.workItem,
          durationMs: result.durationMs,
          delivery: result.delivery,
          failures: result.failures.map(({ title, project, error, steps }) => ({
            title,
            project,
            error: { message: error.message },
            steps,
          })),
          tests: tests.map(({ title, project, quality }) => ({ title, project, quality })),
        };
        await send(
          env.PACK_REPAIR_URL,
          { campaign: item.id, target: item.target, callback, ...repairResult },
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
    if (error.authRequired) {
      gateRound(item);
      try {
        await logEvent(item.target, 'auth', { campaign: item.id, round: item.round });
      } catch (cause) {
        if (!item.exitProgress) throw cause;
        item.error += ' Could not log the authentication pause.';
      }
    }
    await save(item);
  } finally {
    if (controller) activeExits.delete(item.id);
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

export async function campaigns(method, path, input, authorization, actor) {
  if (method === 'POST')
    requireValid(input && typeof input === 'object' && !Array.isArray(input), 'Send a JSON object.');
  if (method === 'GET' && path === '/api/studio')
    return {
      providers,
      demo,
      apps,
      pending: pending(),
      decisions: decisions(),
      vision: visionDestination(),
      visionRoutes:visionRouteLabel(),
      parallel: env.PACK_PARALLEL_RUNNERS === '1',
      authChallenge: authChallenge(),
      targets,
      routes,
      repairReady,
      callbackBase,
      callbackReady: Boolean(env.PACK_CALLBACK_TOKEN),
      fixtureReady,
      beta: true,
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
  if (method === 'POST' && /^\/api\/record\/(start|step|stop|interpret|navigate|cancelQuestion|lookup|windows|selectWindow)$/.test(path)) {
    if (path.endsWith('/start'))
      requireValid(
        !(await db.query("SELECT 1 FROM campaigns WHERE state->>'status' IN ('testing','reporting') LIMIT 1"))
          .rowCount,
        'Runner busy.',
        409,
      );
    const result = await record(path.split('/').at(-1), input, actor);
    if (result.inventory) {
      if (result.inventory.surface === 'windows') {
        result.preview = await previewWindowsMap(result.target, result.inventory);
      } else {
        await logEvent(result.target, 'scan', result.inventory);
        result.published = true;
      }
      delete result.inventory;
    }
    return result;
  }
  if (method === 'POST' && path === '/api/learn') return learn(input);
  if (method === 'POST' && path === '/api/learn/validate') {
    await verifyTabPlan(input.target, input.script, input.mode);
    return {
      count: validatePlan(input.script, input.mode, input.target, input.profiles, input.execution).filter(
        (s) => input.mode !== 'standard' || !s.edge,
      ).length,
    };
  }
  const match = path.match(
    /^\/api\/campaigns\/([a-f0-9-]+)(?:\/(ready|retest|stop|resume|verify|exception|reconcile))?$/,
  );
  if (method === 'POST' && match?.[2] === 'verify') return verifyRound(match[1], input);
  if (method === 'GET' && match && !match[2]) return read(match[1]);
  requireValid(method === 'POST' && (match?.[2] || path === '/api/campaigns'), 'Unknown route', 404);
  if (match?.[2] === 'stop' && activeExits.has(match[1])) {
    const { round, controller } = activeExits.get(match[1]);
    requireValid(input.round === round, 'This round is no longer active.', 409);
    controller.abort(Object.assign(Error('Operator stopped the exit check.'), { stopped: true }));
    return read(match[1]);
  }
  if (match?.[2] === 'ready')
    requireValid(
      env.PACK_CALLBACK_TOKEN && authorization === `Bearer ${env.PACK_CALLBACK_TOKEN}`,
      'Invalid callback token.',
      401,
    );
  const dependencies = { transaction, read, verifyTabPlan, targets };
  const claimed = await claimCampaign(dependencies, match?.[1], match?.[2], input, async (client, item) => {
    if (match) {
      if (match[2] === 'exception') {
        requireValid(
          item.round === input.round &&
            item.results.at(-1)?.round === item.round &&
            item.results.at(-1)?.release?.underlying !== 'ready',
          'Choose the current blocked or incomplete result.',
          409,
        );
        requireValid(
          ['waiting', 'failed', 'exhausted', 'passed', 'auth_required'].includes(item.status),
          'Exceptions can be recorded after a campaign has started.',
          409,
        );
        const exception = recordException(item, input);
        const latest = item.results?.at(-1);
        if (latest?.release) {
          latest.release.exceptions = activeExceptions(item, latest.runId);
          latest.release.state = latest.release.underlying === 'ready' ? 'ready' : 'exception';
        }
        await save(item, client);
        return { ...item, exception };
      }
      if (match[2] === 'reconcile') {
        requireValid(item.output !== 'JSON', 'JSON delivery has no tracker receipt.', 409);
        requireValid(
          ['waiting', 'failed', 'exhausted', 'passed', 'stopped', 'error'].includes(item.status),
          'Tracker reconciliation is unavailable while this campaign is active.',
          409,
        );
        const delivery = [...(item.deliveries || [])]
          .reverse()
          .find((entry) => ['error', 'pending'].includes(entry.status));
        requireValid(delivery, 'There is no failed tracker delivery to reconcile.', 409);
        requireValid(
          input.confirmedAbsent === true,
          'Confirm the tracker issue is absent before retrying a failed creation.',
          409,
        );
        const resultIndex = deliveryResultIndex(item.results, delivery);
        const previousStatus = item.status;
        item.status = 'reporting';
        await save(item, client);
        return { ...item, reconcile: { resultIndex, previousStatus } };
      }
      if (match[2] === 'stop') {
        item.status = 'stopped';
        await save(item, client);
        return item;
      }
      if (match[2] === 'resume') validateExitRegistration(item.target, item.exitProgress);
      validatePlan(item.script, item.mode, item.target, item.profiles, item.execution);
      if (match[2] === 'ready' || (match[2] === 'retest' && item.release?.verified)) {
        const receipt = validateDeployment(input, item.release);
        if (receipt.verified) {
          item.release.deployments ??= [];
          item.release.deployments.push(receipt);
          item.release.deployment = receipt;
          item.release.build = receipt.build;
          if (receipt.commit) item.release.commit = receipt.commit;
        }
      }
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
      const migration = exitMigration(script, input.migration);
      requireValid(migration !== null, 'Migration evidence must match the reviewed scenarios.');
      const campaignSettings = settings(input);
      const release = releaseSettings(input);
      if (input.library) {
        release.planId = await replayId(client, input.library, campaignSettings, script, migration);
        release.planVersion = null;
      }
      const fixture = fixturePolicy({ ...input, profiles: campaignSettings.profiles });
      const knowledge = await verifyKnowledge({
        target: campaignSettings.target,
        knowledge: input.knowledge,
        migration,
        plan: script,
      });
      item = {
        ...campaignSettings,
        ...(migration ? { migration } : {}),
        video:videoPolicy(input.video,campaignSettings.profiles),
        adaptive: input.adaptive === true,
        askAgain: input.askAgain === true,
        autoHeal: Boolean(input.library && release.planId && input.autoHeal === true),
        name,
        script,
        output,
        ...(output !== 'JSON' ? { trackerDestination: trackerDestination(output) } : {}),
        ...(output === 'ADO' ? { destination: ado.destination } : {}),
        limit,
        repair: Boolean(repair),
        fixture,
        id: randomUUID(),
        round: 1,
        results: [],
        release: {
          ...release,
          planId: release.planId || randomUUID(),
          planVersion:
            release.planVersion || planFingerprint({ ...input, profiles: campaignSettings.profiles }),
          deployments: [],
          exceptions: [],
        },
        ...(knowledge ? { knowledge } : {}),
      };
    }
    const running = await client.query(
      "SELECT state->>'target' AS target FROM campaigns WHERE state->>'status' IN ('testing','reporting')",
    );
    requireValid(
      !running.rows.some((r) => runnerKey(r.target) === runnerKey(item.target)),
      'Runner busy. Retry after the current run.',
      409,
    );
    requireValid(!isRecording(item.target), 'Finish your active session before starting a campaign.', 409);
    item.status = 'testing';
    gateRound(item, match?.[2] === 'resume' ? item.mfaVerified : undefined);
    if (item.mfaPending?.length === 0) {
      item.status = 'testing';
      delete item.error;
      delete item.mfaVerified;
    }
    if (match?.[2] !== 'resume') {
      await logEvent(
        item.target,
        'start',
        { campaign: item.id, round: item.round, auth: item.status === 'auth_required' },
        client,
      );
    }
    await save(item, client);
    return item;
  });
  if (match?.[2] === 'reconcile') {
    const reconciliation = claimed.reconcile;
    delete claimed.reconcile;
    const result = claimed.results[reconciliation.resultIndex];
    try {
      result.delivery = await deliver(claimed, result);
    } catch (error) {
      result.delivery = `${claimed.output} delivery failed: ${error.message}`;
    }
    claimed.status = reconciliation.previousStatus;
    await save(claimed);
  }
  if (claimed.status === 'testing') void run(claimed).catch(console.error);
  return claimed;
}
