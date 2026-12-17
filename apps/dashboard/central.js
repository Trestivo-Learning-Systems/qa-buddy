import { apiBase, selectProject } from './scope.js';
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const date = (v) => new Date(v).toLocaleString();
const option = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
const options = (items, value = 'id', label = 'name') =>
  items.map((item) => option(item[value], item[label])).join('');
const button = (name, text) => `<button type="button" class="light" data-tab="${name}">${text}</button>`;
const field = (label, name, attrs = '') => `<label>${label}<input name="${name}" ${attrs} required></label>`;
const pick = (label, name, choices) =>
  `<label>${label}<select name="${name}" required>${choices}</select></label>`;
const form = (action, content, save) =>
  `<form data-action="${action}">${content}<button>${save}</button></form>`;
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
const card = (title, body) => `<section><h3>${title}</h3>${body}</section>`;
const list = (rows, empty) =>
  rows.length ? rows.map((text) => `<div class="hub-item">${text}</div>`).join('') : `<p>${empty}</p>`;
async function call(path, data) {
  const r = await fetch(
    path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  );
  if (r.status === 401) location.reload();
  const result = await r.json();
  if (!r.ok) throw Error(result.error || 'Request failed.');
  return result;
}

export async function startTeam(account, { root, request, error, unlock }) {
  const selected = new URLSearchParams(location.search).get('project');
  const current = account.projects.find((p) => p.id === selected && !p.archived);
  const available = account.projects.filter((p) => !p.archived);
  const choose = (id) => location.assign('/?project=' + encodeURIComponent(id) + '#workspace');
  if (!account.signedIn) {
    const change = account.changeRequired;
    document.title = 'Team sign-in · QA Buddy';
    root.innerHTML = `<b>QA BUDDY · TEAM SERVER</b><h1 id="accountHeading">${change ? 'Choose your password' : 'Sign in'}</h1>
      ${change ? '<p>Replace the temporary password with a different one of at least 15 characters.</p>' : ''}
      <form>${change ? '' : field('Username', 'username', 'autocomplete="username"')}
        ${field(change ? 'New password' : 'Password', 'password', 'type="password" maxlength="512" autocomplete="' + (change ? 'new-password' : 'current-password') + '"')}
        ${change ? field('Confirm new password', 'repeat', 'type="password" autocomplete="new-password"') : ''}
        <button>${change ? 'Save password' : 'Sign in'}</button></form>
        ${account.sso && !change ? '<button class="light" id="microsoft">Sign in with Microsoft</button>' : ''}
        ${change ? '<button class="light" id="exitTeam">Sign out</button>' : ''}`;
    if (location.search.includes('signin=failed'))
      error('Microsoft sign-in failed. Check that your account has been added to this server.');
    root.querySelector('#microsoft')?.addEventListener('click', () => location.assign('/api/account/entra'));
    root.querySelector('#exitTeam')?.addEventListener('click', async () => {
      await request('/logout', {});
      location.replace('/');
    });
    root.querySelector('input').focus();
    root.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const { repeat, ...data } = Object.fromEntries(new FormData(e.target));
      if (change && data.password !== repeat) return error('The passwords do not match.');
      const submit = e.target.querySelector('button');
      submit.disabled = true;
      try {
        await request(change ? '/password' : '/login', data);
        location.replace(selected ? '/?project=' + encodeURIComponent(selected) : '/');
      } catch (err) {
        error(err.message);
        submit.disabled = false;
      }
    };
    return;
  }
  if (!current) {
    if (!selected && available.length === 1) {
      history.replaceState(null, '', '/?project=' + available[0].id + location.hash);
      return startTeam(account, { root, request, error, unlock });
    }
    root.innerHTML = `<b>TEAM SERVER · ${esc(account.username)}</b><h1 id="accountHeading">Choose a project</h1>
      ${available.length ? available.map((p) => `<button data-project="${p.id}">${esc(p.name)} · ${p.role}</button>`).join('') : '<p>Ask a server administrator to assign you to a project, then refresh this page.</p>'}
      <button id="exitTeam" class="light">Sign out</button>`;
    for (const btn of root.querySelectorAll('[data-project]'))
      btn.onclick = () => choose(btn.dataset.project);
    root.querySelector('#exitTeam').onclick = async () => {
      await request('/logout', {});
      location.replace('/');
    };
    return;
  }
  selectProject(current.id);
  const strip = document.createElement('div');
  strip.id = 'teamStrip';
  strip.innerHTML = `<div><label>Project <select id="projectPicker">${options(available)}</select></label>
    <span>${esc(account.username)} · ${account.admin ? 'Server admin' : current.role}</span>
    ${button('queue', 'Run queue')}${button('shares', 'Shared tests')}${current.role === 'manager' ? button('history', 'Activity') : ''}
    ${account.passwordAccount ? button('password', 'My password') : ''}
    ${account.admin ? button('projects', 'Administration') : ''}</div>`;
  document.querySelector('header').before(strip);
  const picker = strip.querySelector('select');
  picker.value = current.id;
  picker.onchange = () => choose(picker.value);
  const modal = document.createElement('dialog');
  modal.id = 'teamConsole';
  modal.setAttribute('aria-labelledby', 'teamHeading');
  document.body.append(modal);
  modal.innerHTML = `<div class="hub-head"><div><small>${esc(current.name)} · ${current.role}</small><h2 id="teamHeading"></h2></div><button type="button" class="light" data-close>Close</button></div>
    <div class="hub-tabs"></div><p role="status"></p><div id="teamContent"></div>`;
  const content = modal.querySelector('#teamContent'),
    status = modal.querySelector('[role=status]');
  const tabs = {
    password: 'My password',
    queue: 'Run queue',
    shares: 'Shared tests',
    history: 'Project activity',
    projects: 'Projects',
    runners: 'Runners',
    research: 'AI & knowledge sources',
    network: 'Network',
    users: 'Users',
    groups: 'Groups',
    access: 'Access',
    audit: 'Server activity',
  };
  const admin = ['projects', 'runners', 'research', 'network', 'users', 'groups', 'access', 'audit'];
  let tab,
    generation = 0;
  const adminData = () => call('/api/admin');
  const project = (path, data) => call(apiBase + '/team/' + path, data);
  const historyList = (rows) =>
    list(
      rows.map(
        (row) => `<div><strong>${esc(row.actor)} · ${esc(row.action)}</strong>
    <p>${esc(row.subject || '')} ${esc(account.projects.find((p) => p.id === row.project)?.name || '')}</p></div><small>${date(row.recorded)} · ${row.status}</small>`,
      ),
      'No activity yet.',
    );
  async function show(next, notice = '') {
    const version = ++generation;
    tab = next;
    if (!modal.open) modal.showModal();
    modal.querySelector('h2').textContent = tabs[tab];
    modal.querySelector('.hub-tabs').innerHTML =
      (tab === 'password'
        ? ['password']
        : admin.includes(tab)
          ? admin
          : ['queue', 'shares', ...(current.role === 'manager' ? ['history'] : [])]
      )
        .map((key) => button(key, tabs[key]))
        .join('') + button(tab, 'Refresh');
    modal.querySelector('[data-tab="' + tab + '"]').setAttribute('aria-current', 'page');
    status.textContent = notice;
    content.textContent = 'Loading…';
    try {
      const latest = await request();
      if (version !== generation) return;
      if (!latest.signedIn || !latest.projects.some((p) => p.id === current.id && !p.archived))
        return location.replace('/');
      account = latest;
      picker.innerHTML = options(account.projects.filter((p) => !p.archived));
      picker.value = current.id;
      if (tab === 'password') {
        const secret = 'type="password" maxlength="512" ';
        content.innerHTML = card(
          'Change your password',
          '<p>Use at least 15 characters. Saving signs out your other sessions.</p>' +
            form(
              'password',
              field('Current password', 'currentPassword', secret + 'autocomplete="current-password"') +
                field('New password', 'password', secret + 'autocomplete="new-password" minlength="15"') +
                field('Confirm new password', 'repeat', secret + 'autocomplete="new-password"'),
              'Save password',
            ),
        );
        return;
      }
      if (tab === 'research') {
        const { researchPanel } = await import('./research-ui.js');
        const { apps } = await call(apiBase + '/studio');
        if (version !== generation) return;
        content.innerHTML = pick('Application','application',options(apps,'target','label')) + '<section></section>';
        const picker = content.querySelector('select');
        const panel = content.querySelector('section');
        picker.onchange = () => researchPanel(panel,(path,data) => call(apiBase + '/' + path,data),picker.value,true);
        return picker.onchange();
      }
      if (tab === 'network') {
        const info = await call('/api/admin/network');
        if (version === generation) content.innerHTML = network(info);
        return;
      }
      const data = await (admin.includes(tab) ? adminData() : project('overview'));
      if (version !== generation) return;
      if (tab === 'runners') {
        const [{ runners }, parallel] = await Promise.all([
          call(apiBase + '/pairing'),
          call('/api/admin/parallel'),
        ]);
        if (version !== generation) return;
        const destinations = account.projects.filter((p) => p.id !== current.id && !p.archived);
        content.innerHTML =
          card(
            'Parallel execution',
            '<p>Allow independent campaigns on separate runners within each project. Local applications share one slot per project.</p>' +
              '<p>Currently ' +
              (parallel.active ? 'on' : 'off') +
              '. ' +
              (parallel.pinned
                ? 'Controlled by PACK_PARALLEL_RUNNERS.</p>'
                : (parallel.selected !== parallel.active ? 'A change is pending restart.' : '') +
                  '</p>' +
                  form(
                    'parallel',
                    '<label><input type="checkbox" name="parallel" ' +
                      (parallel.selected ? 'checked' : '') +
                      '> Enable parallel execution for all projects</label>',
                    'Save for next restart',
                  )),
          ) +
          card(
            'Runners in ' + esc(current.name),
            '<p><a href="#connections/pairing">Pair, verify or disconnect a runner</a> in this project.</p>' +
              list(
                runners.map((r) => esc(r.label) + ' · ' + esc(r.kind) + ' · ' + esc(r.runner)),
                'No runners paired yet.',
              ),
          ) +
          (runners.length && destinations.length
            ? card(
                'Assign to another project',
                '<p>The destination gains access to this application and its runner profiles. Disconnect in each project separately.</p>' +
                  form(
                    'assign',
                    pick('Runner', 'target', options(runners, 'target', 'label')) +
                      pick('Destination project', 'destination', options(destinations)),
                    'Assign runner',
                  ),
              )
            : '');
      } else if (tab === 'history' || tab === 'audit')
        content.innerHTML = historyList(data.history || data.audit);
      else if (admin.includes(tab)) content.innerHTML = manage(tab, data, account);
      else {
        const library = await call(apiBase + '/library');
        const studio = await call(apiBase + '/studio');
        if (version !== generation) return;
        content.innerHTML = work(tab, data, account, current, library, studio.apps);
      }
    } catch (err) {
      if (version === generation) content.textContent = err.message;
    }
  }
  function navigate(event) {
    const target = event.target.closest('[data-tab]');
    if (target) void show(target.dataset.tab);
    if (event.target.closest('[data-close],a')) modal.close();
  }
  strip.onclick = navigate;
  modal.onclick = navigate;
  modal.addEventListener('submit', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const form = e.target,
      action = form.dataset.action;
    const data = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      for (const key of ['archived', 'enabled', 'add']) if (key in data) data[key] = data[key] === 'true';
      if (data.test) {
        const [id, revision] = data.test.split(':');
        Object.assign(data, { id, revision: Number(revision) });
        delete data.test;
      }
      if (data.due) data.due = new Date(data.due).toISOString();
      if (action === 'parallel') {
        const result = await call('/api/admin/parallel', { enabled: 'parallel' in data });
        return show('runners', result.active === result.selected
          ? 'Saved. No restart needed.'
          : 'Saved. Finish active campaigns before restarting QA Buddy to apply the change.');
      }
      if (action === 'addresses') {
        const addresses = new FormData(form).getAll('address');
        if (!addresses.length) throw Error('Select at least one address.');
        if (
          !addresses.includes(form.dataset.connected) &&
          !confirm(
            'The current connection address will be removed. Check that the team URL can reach a selected address before restarting. Save anyway?',
          )
        ) {
          btn.disabled = false;
          return;
        }
        await call('/api/admin/network', { addresses });
        return show('network', 'Saved. Restart QA Buddy on the server to apply the selection.');
      }
      if (action === 'password') {
        if (data.password !== data.repeat) throw Error('The passwords do not match.');
        await request('/password', { password: data.password, currentPassword: data.currentPassword });
        return show('password', 'Password changed. Other sessions were signed out.');
      }
      if (
        action === 'archive' &&
        data.archived &&
        !confirm('Archive this project and cancel pending jobs? Finish active tests first.')
      ) {
        btn.disabled = false;
        return;
      }
      if (admin.includes(tab) && action !== 'assign') await call('/api/admin', { action, ...data });
      else await project(action, data);
      if (data.archived && data.project === current.id) return location.replace('/');
      const message =
        action === 'import'
          ? 'Saved to the project library.'
          : action === 'queue'
            ? 'Test queued. Refresh to check its status.'
            : action === 'project'
              ? 'Project created. Select it in the project menu to begin.'
              : 'Changes saved.';
      await show(tab, message);
    } catch (err) {
      status.textContent = err.message;
      btn.disabled = false;
    }
  });
  await unlock(false);
  document.querySelector('#signOut').onclick = async () => {
    await request('/logout', {});
    location.replace('/');
  };
}

function network({ origin, active, fingerprint, expires, selected, pinned, available, connected }) {
  const pending = selected.length !== active.length || active.some((ip) => !selected.includes(ip));
  const options = available
    .map(
      ({ name, address, internal }) =>
        `<label><input type="checkbox" name="address" value="${esc(address)}" ${selected.includes(address) ? 'checked' : ''} ${pinned ? 'disabled' : ''} />
      <span><strong>${esc(address)}</strong><small>${esc(name)} · ${internal ? 'Local only' : 'Network'}${active.includes(address) ? ' · Listening' : ''}${connected === address ? ' · Current connection' : ''}</small></span></label>`,
    )
    .join('');
  return (
    card(
      'Team HTTPS address',
      `<p class="network-value"><strong>${esc(origin)}</strong></p>
    <p class="network-value">Listening on ${esc(active.join(', '))}</p>
    <details><summary>Certificate · expires ${esc(date(expires))}</summary><p>Compare this SHA-256 fingerprint on the client before accepting a test certificate.</p><code class="network-value">${esc(fingerprint)}</code></details>`,
    ) +
    card(
      'Server addresses',
      `<p>Choose which interfaces accept team connections after the next restart. Clients use the same HTTPS address on every network.</p>
      ${!selected.length ? '<p>Saved addresses are unavailable. Choose a new selection.</p>' : pending ? '<p><strong>Restart pending.</strong> The selection below will replace the active addresses.</p>' : ''}
      ${pinned ? '<p>Managed by PACK_CENTRAL_BIND on the server. Change that list or remove it to use these controls.</p>' : ''}
      <form data-action="addresses" data-connected="${esc(connected)}">
      <fieldset class="network-list"><legend>Available on this server</legend>${options}</fieldset>
      ${pinned ? '' : '<button>Save for next restart</button>'}</form>`,
    )
  );
}

function manage(tab, { users, groups, people, access }, account) {
  const projects = account.projects;
  const username = pick('User', 'username', options(users, 'name'));
  const password = field(
    'Temporary password',
    'password',
    'type="password" minlength="15" maxlength="512" autocomplete="new-password"',
  );
  const project = pick('Project', 'project', options(projects));
  const projectName = field('Project name', 'name', 'maxlength="70"');
  if (tab === 'projects')
    return (
      card('New project', form('project', projectName, 'Create project')) +
      card(
        'Project directory',
        list(
          projects.map(
            (p) =>
              `<div><strong>${esc(p.name)}</strong> · ${p.archived ? 'Archived' : 'Active'}</div>` +
              (p.id === 'default'
                ? ''
                : form(
                    'archive',
                    hidden('project', p.id) + hidden('archived', !p.archived),
                    p.archived ? 'Reopen' : 'Archive',
                  )),
          ),
          'No projects.',
        ),
      ) +
      card(
        'Rename a project',
        form('rename', project + field('New name', 'name', 'maxlength="70"'), 'Rename'),
      ) +
      card(
        'Assign a remote runner',
        '<p>Switch to the project, then open <a href="#connections/pairing">Connections → Remote runners</a>. Only that project can use its paired runners.</p>',
      )
    );
  if (tab === 'users')
    return (
      card(
        'New local user',
        '<p>Use at least 15 characters. The user must change the password at first sign-in. Assign access separately.</p>' +
          form(
            'user',
            field('Username', 'username', 'maxlength="64" autocomplete="off"') + password,
            'Add user',
          ),
      ) +
      (account.sso
        ? card(
            'Microsoft Entra user',
            form('user', field('Username', 'username') + field('Entra object ID', 'oid'), 'Link identity'),
          )
        : '') +
      card(
        'Managed accounts',
        list(
          users.map(
            (u) =>
              `<div><strong>${esc(u.name)}</strong> · ${u.oid ? 'Microsoft' : u.must_change ? 'Password change due' : 'Local'} · ${u.enabled ? 'Enabled' : 'Disabled'}</div>` +
              form(
                'enable',
                hidden('username', u.name) + hidden('enabled', !u.enabled),
                u.enabled ? 'Disable' : 'Enable',
              ),
          ),
          'Add a user to grant project access.',
        ),
      ) +
      (users.some((u) => !u.oid)
        ? card(
            'Reset a local password',
            form(
              'reset',
              pick(
                'User',
                'username',
                options(
                  users.filter((u) => !u.oid),
                  'name',
                ),
              ) + password,
              'Reset and sign out',
            ),
          )
        : '')
    );
  if (tab === 'groups')
    return (
      card('New group', form('group', field('Group name', 'name', 'maxlength="70"'), 'Create group')) +
      card(
        'Group membership',
        (groups.length && users.length
          ? form(
              'member',
              pick('Group', 'name', options(groups, 'name')) + username + hidden('add', true),
              'Add member',
            )
          : '') +
          list(
            groups.map(
              (g) =>
                `<strong>${esc(g.name)}</strong><div>` +
                people
                  .filter((p) => p.group_name === g.name)
                  .map((p) =>
                    form(
                      'member',
                      hidden('name', g.name) + hidden('username', p.username) + hidden('add', false),
                      'Remove ' + esc(p.username),
                    ),
                  )
                  .join('') +
                '</div>',
            ),
            'Create a group first.',
          ),
      )
    );
  const subjects =
    users.map((u) => option('user:' + u.name, 'User · ' + u.name)).join('') +
    groups.map((g) => option('group:' + g.name, 'Group · ' + g.name)).join('');
  return (
    card(
      'Grant or update access',
      '<p>The highest role from direct and group grants applies. Server administrators can manage every project.</p>' +
        (subjects
          ? form(
              'grant',
              project +
                pick('User or group', 'subject', subjects) +
                pick(
                  'Role',
                  'role',
                  option('viewer', 'Viewer') + option('tester', 'Tester') + option('manager', 'Manager'),
                ),
              'Save access',
            )
          : '<p>Add a user or group first.</p>'),
    ) +
    card(
      'Assignments',
      list(
        access.map(
          (a) =>
            `<span><strong>${esc(projects.find((p) => p.id === a.project)?.name)}</strong> · ${esc(a.subject)} · ${a.role}</span>` +
            form(
              'grant',
              hidden('project', a.project) + hidden('subject', a.subject) + hidden('role', 'remove'),
              'Revoke',
            ),
        ),
        'No roles assigned yet.',
      ),
    )
  );
}

function work(tab, { jobs, shares }, account, current, library, apps) {
  const editor = current.role !== 'viewer';
  const revision = (items) =>
    pick(
      'Saved revision',
      'test',
      items
        .map((t) => option(t.id + ':' + t.revision, t.name + ' · v' + t.revision + ' · ' + t.target))
        .join(''),
    );
  if (tab === 'queue') {
    const tests = library.filter((t) => t.execution === 'unattended');
    return (
      (editor
        ? card(
            'Schedule a saved test',
            tests.length
              ? '<p>Leave the time blank to run as soon as the runner is available. Times use this browser’s time zone. Each job runs once with JSON delivery.</p>' +
                  form(
                    'queue',
                    revision(tests) +
                      '<label>When (optional)<input type="datetime-local" name="due"></label>',
                    'Queue test',
                  )
              : '<p>Save an unattended test in the <a href="#library">test library</a> first.</p>',
          )
        : '') +
      card(
        'Recent jobs',
        list(
          jobs.map(
            (j) =>
              `<div><strong>${esc(j.name)} · v${esc(j.revision)}</strong><p>${date(j.due)} · ${esc(j.author)} · ${esc(j.status)}</p>
        <small>${esc(j.note)}</small></div>` +
              (j.campaign
                ? `<a href="#detail/${esc(j.campaign)}">Open campaign</a>`
                : j.status === 'queued' &&
                    editor &&
                    (current.role === 'manager' || j.author === account.username)
                  ? form('cancel', hidden('id', j.id), 'Cancel')
                  : ''),
          ),
          'No queued tests yet.',
        ),
      )
    );
  }
  const destinations = account.projects.filter(
    (p) => !p.archived && p.id !== current.id && p.role !== 'viewer',
  );
  return (
    (current.role === 'manager'
      ? card(
          'Share a library revision',
          library.length && destinations.length
            ? '<p>Share a snapshot of the script and test data. Review it for private values first. The destination chooses its own application.</p>' +
                form(
                  'share',
                  revision(library) + pick('Destination project', 'destination', options(destinations)),
                  'Share revision',
                )
            : '<p>Save a revision and request tester access to another project to share it.</p>',
        )
      : '') +
    card(
      'Available to this project',
      list(
        shares
          .filter((s) => s.destination === current.id)
          .map(
            (s) =>
              `<div><strong>${esc(s.plan.name)} · v${s.plan.revision}</strong>
      <p>From ${esc(s.project_name)} · ${esc(s.author)}</p><details><summary>Review steps and data</summary><pre>${esc(s.plan.script)}\n${esc(JSON.stringify(s.plan.data, null, 2))}</pre></details></div>` +
              (editor
                ? form(
                    'import',
                    hidden('id', s.id) +
                      pick('Application', 'target', options(apps, 'target', 'label')) +
                      field('Save as', 'name', 'maxlength="80" value="' + esc(s.plan.name) + '"'),
                    'Copy to library',
                  )
                : ''),
          ),
        'No shared revisions.',
      ),
    ) +
    (current.role === 'manager'
      ? card(
          'Shared from this project',
          list(
            shares
              .filter((s) => s.source === current.id)
              .map(
                (s) =>
                  `<span>${esc(s.plan.name)} · v${s.plan.revision} → ${esc(s.project_name)}</span>` +
                  form('withdraw', hidden('id', s.id), 'Withdraw'),
              ),
            'Nothing shared yet.',
          ),
        )
      : '')
  );
}
