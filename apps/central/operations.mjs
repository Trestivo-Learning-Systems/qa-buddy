import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { requireValid as check } from '../api/http.mjs';
import { expand } from '../dashboard/library.js';
import { memberships, audit } from './store.mjs';
import { uuid } from './identity.mjs';

export function operations(db, auth, workers) {
  async function access(person, id) {
    const project = (await memberships(db, person)).find((p) => p.id === id && !p.archived);
    check(project, 'Project access required.', 403);
    return project;
  }
  async function revision(project, person, input) {
    const library = await workers.api(project, person, '/api/library');
    const plan = library.find((item) => item.id === input.id && item.revision === input.revision);
    check(plan, 'Choose a saved test revision.', 404);
    return plan;
  }
  async function projectAction(project, person, path, input) {
    const id = project.id;
    if (!input && path === 'overview') {
      const jobs = (
        await db.query(
          `SELECT id,author,due,status,campaign,note,plan->>'name' AS name,plan->>'revision' AS revision
        FROM hub_jobs WHERE project=$1 ORDER BY (status='queued') DESC,due DESC LIMIT 100`,
          [id],
        )
      ).rows;
      const shares = (
        await db.query(
          `SELECT s.*,p.name AS project_name FROM hub_shares s JOIN hub_projects p ON
        p.id=CASE WHEN source=$1 THEN destination ELSE source END WHERE (source=$1 OR destination=$1)
        AND NOT p.archived ORDER BY created DESC`,
          [id],
        )
      ).rows;
      const history =
        project.role === 'manager'
          ? (await db.query('SELECT * FROM hub_audit WHERE project=$1 ORDER BY id DESC LIMIT 100', [id])).rows
          : [];
      return { jobs, shares, history };
    }
    check(input && project.role !== 'viewer', 'Tester access required.', 403);
    if (path === 'queue') {
      const due = input.due ? new Date(input.due) : new Date();
      check(
        Number.isFinite(due.valueOf()) && due.valueOf() >= Date.now() - 60000,
        'Choose a future execution time.',
      );
      const plan = await revision(project, person, input);
      check(plan.execution === 'unattended', 'Queue only unattended library revisions.');
      const job = randomUUID();
      await db.query(
        "INSERT INTO hub_jobs(id,project,author,due,plan,status) VALUES($1,$2,$3,$4,$5,'queued')",
        [job, id, person.name, due, plan],
      );
      return { id: job };
    }
    if (path === 'cancel') {
      check(uuid(input.id), 'Choose a job.');
      const result = await db.query(
        `UPDATE hub_jobs SET status='cancelled' WHERE id=$1 AND project=$2 AND status='queued'
        AND (author=$3 OR $4)`,
        [input.id, id, person.name, project.role === 'manager'],
      );
      check(result.rowCount, 'Only pending jobs you manage can be cancelled.', 409);
      return { cancelled: true };
    }
    if (path === 'assign') {
      check(
        person.admin && input.destination !== id && typeof input.target === 'string',
        'Server administrator required.',
        403,
      );
      const dest = await access(person, input.destination);
      const result = await workers.assign(project, dest, input.target);
      await audit(db, person.name, dest.id, 'runner.assigned', input.target);
      return result;
    }
    if (path === 'share') {
      check(
        project.role === 'manager' && input.destination !== id,
        'Select another project as a manager.',
        403,
      );
      const destination = await access(person, input.destination);
      check(destination.role !== 'viewer', 'Tester access to the destination is required.', 403);
      const { script, data, name, mode, revision: version } = await revision(project, person, input);
      const share = randomUUID();
      await db.query('INSERT INTO hub_shares(id,source,destination,author,plan) VALUES($1,$2,$3,$4,$5)', [
        share,
        id,
        destination.id,
        person.name,
        { name, script, data, mode, revision: version },
      ]);
      return { id: share };
    }
    if (path === 'withdraw') {
      check(project.role === 'manager' && uuid(input.id), 'Manager access required.', 403);
      check(
        (await db.query('DELETE FROM hub_shares WHERE id=$1 AND source=$2', [input.id, id])).rowCount,
        'Share not found.',
        404,
      );
      return { withdrawn: true };
    }
    if (path === 'import') {
      check(uuid(input.id), 'Choose a shared test.');
      const share = (
        await db.query(
          `SELECT plan FROM hub_shares s JOIN hub_projects p ON p.id=s.source
        WHERE s.id=$1 AND s.destination=$2 AND NOT p.archived`,
          [input.id, id],
        )
      ).rows[0];
      check(share, 'Shared revision unavailable.', 404);
      const { name, script, data, mode } = share.plan;
      return workers.api(project, person, '/api/library', {
        name: input.name || name,
        script,
        data,
        mode,
        target: input.target,
      });
    }
    check(false, 'Unknown project operation.', 404);
  }

  async function dispatch(job) {
    const claimed = await db.query(
      "UPDATE hub_jobs SET status='dispatching' WHERE id=$1 AND status='queued' RETURNING id",
      [job.id],
    );
    if (!claimed.rowCount) return;
    let status = 'failed',
      campaign = null,
      note = null;
    try {
      const person = await auth.identity(job.author);
      const project = await access(person, job.project);
      check(project.role !== 'viewer', 'Execution access was revoked.', 403);
      const plan = await revision(project, person, job.plan);
      check(isDeepStrictEqual(plan, job.plan), 'Saved revision changed.', 409);
      const result = await workers.api(project, person, '/api/campaigns', {
        ...plan,
        script: expand(plan.script, plan.data),
        library: { id: plan.id, revision: plan.revision },
        output: 'JSON',
        limit: 1,
        fixture: 'none',
        repair: false,
      });
      campaign = result.id;
      status = 'launched';
    } catch (error) {
      if (error.status === 409 && /runner busy|active session/i.test(error.message)) status = 'queued';
      note = error.status
        ? error.message.slice(0, 160)
        : 'Dispatch interrupted. Check the journal before retrying.';
    }
    await db.query(
      `UPDATE hub_jobs SET status=$2,campaign=$3,note=$4,
      retry_after=CASE WHEN $2='queued' THEN now()+interval '5 seconds' END WHERE id=$1`,
      [job.id, status, campaign, note],
    );
    if (status !== 'queued')
      await audit(db, job.author, job.project, 'queue.' + status, job.id, status === 'launched' ? 200 : 409);
  }
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const { rows } = await db.query(
        "SELECT * FROM hub_jobs WHERE status='queued' AND due<=now() AND (retry_after IS NULL OR retry_after<=now()) ORDER BY due,id LIMIT 50",
      );
      for (const job of rows) await dispatch(job);
    } finally {
      running = false;
    }
  }
  return { access, projectAction, tick };
}
