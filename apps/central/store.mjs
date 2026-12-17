import { randomUUID } from 'node:crypto';
import { requireValid as check } from '../api/http.mjs';
import { roles, validName, passwordRecord, uuid } from './identity.mjs';

export async function install(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hub_settings (
      singleton boolean PRIMARY KEY CHECK (singleton), parallel_runners boolean NOT NULL
    );
    INSERT INTO hub_settings VALUES (true,true) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS hub_projects (
      id text PRIMARY KEY, name text UNIQUE NOT NULL, space text UNIQUE, archived boolean NOT NULL DEFAULT false
    );
    INSERT INTO hub_projects(id,name) VALUES ('default','Default Project') ON CONFLICT(id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS hub_users (
      name text PRIMARY KEY, salt bytea, digest bytea, tenant uuid, oid uuid UNIQUE, enabled boolean NOT NULL DEFAULT true,
      version integer NOT NULL DEFAULT 1, must_change boolean NOT NULL DEFAULT true,
      CHECK ((oid IS NULL AND digest IS NOT NULL AND salt IS NOT NULL) OR (oid IS NOT NULL AND digest IS NULL AND salt IS NULL))
    );
    ALTER TABLE hub_users ADD COLUMN IF NOT EXISTS tenant uuid;
    CREATE TABLE IF NOT EXISTS hub_groups (name text PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS hub_members (
      group_name text REFERENCES hub_groups ON DELETE CASCADE, username text REFERENCES hub_users ON DELETE CASCADE,
      PRIMARY KEY(group_name,username)
    );
    CREATE TABLE IF NOT EXISTS hub_access (
      project text REFERENCES hub_projects, subject text NOT NULL, role text NOT NULL CHECK (role IN ('viewer','tester','manager')),
      PRIMARY KEY(project,subject)
    );
    CREATE TABLE IF NOT EXISTS hub_audit (
      id bigserial PRIMARY KEY, recorded timestamptz DEFAULT now(), actor text NOT NULL, project text, action text NOT NULL, subject text, status int
    );
    CREATE TABLE IF NOT EXISTS hub_jobs (
      id uuid PRIMARY KEY, project text REFERENCES hub_projects, author text NOT NULL, due timestamptz NOT NULL,
      plan jsonb NOT NULL, status text NOT NULL, campaign uuid, note text
    );
    ALTER TABLE hub_jobs ADD COLUMN IF NOT EXISTS retry_after timestamptz;
    CREATE INDEX IF NOT EXISTS hub_jobs_due ON hub_jobs(status,due);
    CREATE TABLE IF NOT EXISTS hub_shares (
      id uuid PRIMARY KEY, source text REFERENCES hub_projects, destination text REFERENCES hub_projects,
      author text NOT NULL, created timestamptz DEFAULT now(), plan jsonb NOT NULL
    )
  `);
}
export async function audit(db, actor, project, action, subject = null, status = 200) {
  return (
    await db.query(
      'INSERT INTO hub_audit(actor,project,action,subject,status) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [actor, project, action, subject == null ? null : String(subject).slice(0, 120), status],
    )
  ).rows[0].id;
}
export async function memberships(db, person) {
  if (!person || person.changeRequired) return [];
  const { rows } = await db.query(
    `SELECT p.id,p.name,p.space,p.archived,
    ARRAY(SELECT a.role FROM hub_access a WHERE a.project=p.id AND
    (a.subject='user:'||$1 OR a.subject IN (SELECT 'group:'||group_name FROM hub_members WHERE username=$1))) AS roles
    FROM hub_projects p ORDER BY (p.id='default') DESC,p.name`,
    [person.name],
  );
  return rows
    .map(({ roles: grants, ...project }) => ({
      ...project,
      role: person.admin
        ? 'manager'
        : project.id === 'default' && person.legacy
          ? person.legacy
          : roles.findLast((role) => grants.includes(role)),
    }))
    .filter((p) => p.role && (!p.archived || person.admin));
}
export async function administration(db) {
  const rows = async (sql) => (await db.query(sql)).rows;
  return {
    users: await rows('SELECT name,enabled,oid,must_change FROM hub_users ORDER BY name'),
    groups: await rows('SELECT name FROM hub_groups ORDER BY name'),
    people: await rows('SELECT * FROM hub_members ORDER BY group_name,username'),
    access: await rows('SELECT * FROM hub_access ORDER BY project,subject'),
    audit: await rows('SELECT * FROM hub_audit ORDER BY id DESC LIMIT 100'),
  };
}
const exists = async (tx, query, params) =>
  check((await tx.query(query, params)).rowCount, 'Entry not found.', 404);
export async function administer(tx, person, auth, input, sso) {
  check(person.admin, 'A server administrator is required.', 403);
  const { action, project, name, username, subject, role } = input;
  const label = () =>
    check(
      typeof name === 'string' &&
        name.trim() === name &&
        name.length > 0 &&
        name.length <= 70 &&
        !/[\x00-\x1f]/.test(name),
      'Enter a name of 1–70 characters.',
    );
  let id = null,
    detail;
  if (['project', 'rename', 'archive', 'grant'].includes(action)) {
    if (action === 'project') {
      label();
      id = randomUUID();
      const space = 'qb_' + id.replaceAll('-', '');
      await tx.query('CREATE SCHEMA ' + space);
      await tx.query('INSERT INTO hub_projects(id,name,space) VALUES($1,$2,$3)', [id, name, space]);
      detail = name;
    } else {
      id = project;
      await exists(tx, 'SELECT id FROM hub_projects WHERE id=$1', [project]);
      if (action === 'rename') {
        label();
        await tx.query('UPDATE hub_projects SET name=$2 WHERE id=$1', [project, name]);
        detail = name;
      } else if (action === 'archive') {
        check(project !== 'default' && typeof input.archived === 'boolean', 'Choose a non-default project.');
        await tx.query('UPDATE hub_projects SET archived=$2 WHERE id=$1', [project, input.archived]);
        if (input.archived)
          await tx.query("UPDATE hub_jobs SET status='cancelled' WHERE project=$1 AND status='queued'", [
            project,
          ]);
        detail = input.archived ? 'Archived' : 'Reopened';
      } else {
        check(typeof subject === 'string' && /^(user|group):/.test(subject), 'Choose a user or group.');
        const table = subject.startsWith('user:') ? 'hub_users' : 'hub_groups';
        await exists(tx, 'SELECT name FROM ' + table + ' WHERE name=$1', [
          subject.slice(subject.indexOf(':') + 1),
        ]);
        if (role === 'remove')
          await tx.query('DELETE FROM hub_access WHERE project=$1 AND subject=$2', [project, subject]);
        else {
          check(roles.includes(role), 'Choose a project role.');
          await tx.query(
            `INSERT INTO hub_access(project,subject,role) VALUES($1,$2,$3)
            ON CONFLICT(project,subject) DO UPDATE SET role=excluded.role`,
            [project, subject, role],
          );
        }
        detail = subject + ' · ' + role;
      }
    }
  } else if (action === 'user') {
    check(
      validName(username) && !auth.reserved.includes(username),
      'Choose an unused username of 3–64 letters, numbers, dots, hyphens or underscores.',
    );
    if (input.oid) {
      check(sso && uuid(input.oid), 'Configure Entra and enter the user object ID.');
      await tx.query('INSERT INTO hub_users(name,oid,must_change,tenant) VALUES($1,$2,false,$3)', [
        username,
        input.oid,
        sso.tenant,
      ]);
    } else {
      const [salt, digest] = await passwordRecord(username, input.password);
      await tx.query('INSERT INTO hub_users(name,salt,digest) VALUES($1,$2,$3)', [username, salt, digest]);
    }
    detail = username;
  } else if (action === 'enable' || action === 'reset') {
    check(validName(username), 'Choose a managed user.');
    if (action === 'enable') {
      check(typeof input.enabled === 'boolean', 'Choose the account status.');
      await exists(tx, 'UPDATE hub_users SET enabled=$2,version=version+1 WHERE name=$1', [
        username,
        input.enabled,
      ]);
      detail = username + (input.enabled ? ' enabled' : ' disabled');
    } else {
      const [salt, digest] = await passwordRecord(username, input.password);
      await exists(
        tx,
        'UPDATE hub_users SET salt=$2,digest=$3,must_change=true,version=version+1 WHERE name=$1 AND oid IS NULL',
        [username, salt, digest],
      );
      detail = username;
    }
    auth.revoke(username);
  } else if (action === 'group') {
    label();
    await tx.query('INSERT INTO hub_groups(name) VALUES($1)', [name]);
    detail = name;
  } else if (action === 'member') {
    check(typeof input.add === 'boolean', 'Choose a membership action.');
    await tx.query(
      input.add
        ? 'INSERT INTO hub_members(group_name,username) VALUES($1,$2) ON CONFLICT DO NOTHING'
        : 'DELETE FROM hub_members WHERE group_name=$1 AND username=$2',
      [name, username],
    );
    detail = name + (input.add ? ' + ' : ' − ') + username;
  } else check(false, 'Unknown administration action.');
  await audit(tx, person.name, id, action, detail);
  return { id };
}
