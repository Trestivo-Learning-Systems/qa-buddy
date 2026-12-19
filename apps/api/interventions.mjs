import { createHash } from 'node:crypto';
import { db } from './db.mjs';
import { confirmStep } from './sessions.mjs';

export async function logEvent(target, kind, payload, client = db) {
  const { rows } = await client.query(
    'INSERT INTO knowledge_events(target,kind,payload) VALUES ($1,$2,$3) RETURNING id',
    [target, kind, payload],
  );
  return rows[0].id;
}
export const maskStep = (step) =>
  step.replace(/(fill [^|\n]+? = )[^|\n]*/gi, '$1[hidden]').replace(/upload [^|\n]+/gi, 'upload [hidden]');
export const keyOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function decisionScope(item, lane, scenario, index, signature) {
  return keyOf([
    item.target,
    item.script,
    item.profiles,
    item.mode,
    item.testOptions,
    item.fixture,
    item.release?.environment,
    item.release?.planId?.startsWith('library-') ? item.release.planId : null,
    lane,
    scenario,
    index,
    signature,
  ]);
}

export function interventionLog(item) {
  const { target, id: campaign, round } = item;
  const log = (kind, data) => logEvent(target, kind, { campaign, round, ...data });
  return {
    async decide({ step, project, scenario, index, point, prior, signal }) {
      const scope = decisionScope(item, project, scenario, index, [prior, point?.signature]);
      const entry = {
        scope,
        project,
        scenario,
        index,
        step: maskStep(step),
        workflow: item.name,
        environment: item.release?.environment,
        reason: point?.reason || 'Supervised step',
      };
      const reusable = Boolean(
        point?.reusable && item.execution !== 'supervised' && !item.mfaProfiles?.length,
      );
      const { rows } = await db.query(
        "SELECT kind,payload FROM knowledge_events WHERE target=$1 AND kind IN ('default','revoke') AND payload->>'scope'=$2 ORDER BY id DESC LIMIT 1",
        [target, scope],
      );
      const saved = rows[0]?.kind === 'default' ? rows[0].payload : null;
      if (reusable && saved && !item.askAgain && point.choices[saved.choice] === saved.selected) {
        await log('reuse', { ...entry, selected: saved.selected });
        return { choice: saved.choice, label: saved.selected, policy: 'default' };
      }
      const request = await log('request', entry);
      let answer;
      try {
        answer = await confirmStep(campaign, step, project, {
          reason: entry.reason,
          choices: point?.choices,
          reusable,
          previous: saved?.selected,
          scenario: scenario + 1,
          index: index + 1,
        }, signal);
      } catch (error) {
        await log('decision', {
          ...entry,
          request,
          policy: error.answer ? 'aborted' : 'timed out',
          note: error.answer?.note,
        });
        throw error;
      }
      const selected = point?.choices[answer.choice] || 'Proceed';
      const policy = answer.remember ? 'default requested' : 'once';
      const data = { ...entry, request, policy, selected, choice: answer.choice, note: answer.note };
      await log('decision', data);
      return {
        choice: answer.choice,
        label: selected,
        policy,
        commit: answer.remember ? () => log('default', data) : null,
      };
    },
    async observe({ project, scenario, title, trace, error }) {
      await log('observed', {
        project,
        scenario,
        flow: keyOf([title, project]),
        title: maskStep(title),
        passed: !error,
        steps: trace.map(({ step, status, decision, healed }) => ({
          step: maskStep(step),
          status,
          decision,
          healed,
        })),
      });
    },
  };
}
