import { officeSections, pdfSections } from './office.js';

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
};
function button(text, fn) {
  const el = node('button', text);
  el.type = 'button';
  el.className = 'light';
  el.onclick = fn;
  return el;
}
export function describeUpdate(row) {
  const revision = row.library?.revision;
  return (
    {
      saved: 'Saved as library revision ' + revision,
      approved: 'Approved as library revision ' + revision,
      rejected: 'Proposed changes rejected',
      pending: 'Verified changes awaiting manager review in Knowledge',
      observed: 'Outcome recorded. Library unchanged.',
      partial: 'Earlier session steps found. Save the complete path in Review.',
      conflict: 'Library changed separately. Review against the latest steps.',
      verified: 'Verified against the saved workflow',
    }[row.state] || row.state
  );
}
export function evidenceList(root, research = {}, workflow) {
  root.replaceChildren();
  if (workflow) {
    root.append(node('strong', describeUpdate(workflow)));
    if (workflow.screenChanges?.length)
      root.append(node('p', 'Screen structure changed at steps ' + workflow.screenChanges.join(', ')));
    for (const change of workflow.changes || [])
      root.append(
        node(
          'p',
          'Step ' + change.step + ' · ' + (change.before || 'Added') + ' → ' + (change.after || 'Removed'),
        ),
      );
  }
  if (research.references?.length) root.append(node('h3', 'Sources consulted'));
  for (const item of research.references || []) {
    const el = node(
      item.link?.startsWith('https://') ? 'a' : 'span',
      '[' + item.id + '] ' + item.source + ' · ' + item.title,
    );
    if (el.tagName === 'A') {
      el.href = item.link;
      el.rel = 'noopener noreferrer';
      el.target = '_blank';
    }
    const p = node('p');
    p.append(el);
    root.append(p);
  }
  for (const notice of research.notices || []) root.append(node('p', notice));
}

export async function researchPanel(root, api, target, adminView = false) {
  const request = (action, rest = {}) => api('research', { target, action, ...rest });
  const panel = node('div');
  root.replaceChildren(panel);
  const status = node('p', 'Loading project knowledge…');
  status.setAttribute('role', 'status');
  panel.append(status);
  try {
    const data = await request('get');
    const { documents, settings, providers } = data;
    status.textContent = 'Research mode · ' + settings.mode + ' · ' + documents.length + ' manuals';
    if (data.admin) {
      const controls = node('details');
      controls.open = adminView;
      controls.append(node('summary', 'AI & knowledge sources'));
      controls.insertAdjacentHTML(
        'beforeend',
        `
        <p>Settings apply to this application in this project. Configure credentials on the API server. Only approved phrases can reach search providers.</p>
        <h3>Model routing</h3>
        <ol data-models></ol>
        <label><input type="checkbox" name="escalate"> Ask additional eligible models when a problem occurs</label>
        <small>Configure the order and triggers on the API server. Offline uses loopback models only. The first eligible model starts each decision.</small>
        <label>Research mode<select name="mode"><option value="offline">Offline · local model and project sources</option><option value="enterprise">Enterprise · include internal search</option><option value="connected">Connected · include vendor and optional public web search</option></select></label>
        <label><input type="checkbox" name="automatic"> Research unfamiliar screens and errors automatically</label>
        <label><input type="checkbox" name="learn"> Allow verified task learning and change reports</label>
        <label><input type="checkbox" name="cache"> Cache search results for 15 minutes</label>
        <label>Maximum searches per obstacle<input type="number" name="attempts" min="1" max="3"></label>
        <label>Approved search phrases, one per line<textarea name="topics" placeholder="Dispatch scheduling guide&#10;Equipment availability error E402"></textarea></label>
        <small>Only enter generic phrases safe for all enabled services. Never enter test records, secrets or customer data.</small>
        <label>Official vendor documentation hostname<input name="vendor" placeholder="support.microsoft.com"></label>
        <label><input type="checkbox" name="general"> Allow general web results beyond the vendor site</label>
        <h3>Project manuals</h3>
        <p>Review imported text before saving. Relevant passages may be sent to the configured vision model during approved guest sessions.</p>
        <div data-documents></div>
        <label>Import manual<input type="file" accept=".txt,.md,.pdf,.docx,.xlsx"></label>
        <label>Reference title<input name="title" maxlength="120"></label>
        <label>Reference text<textarea name="text" maxlength="120000"></textarea></label>
      `,
      );
      const input = (name) => controls.querySelector('[name="' + name + '"]');
      const routes = controls.querySelector('[data-models]');
      for (const [i, m] of data.models.entries())
        routes.append(
          node(
            'li',
            m.model +
              (m.effort ? ' · ' + m.effort : '') +
              ' · ' +
              m.origin +
              (i ? ' · ' + m.on.join(', ') : ' · initial'),
          ),
        );
      if (!data.models.length) routes.append(node('li', 'No vision model configured'));
      const tools = node(
        'p',
        Object.entries(providers)
          .map(([key, on]) => key + ' · ' + (on ? 'configured' : 'not configured'))
          .join(' / '),
      );
      controls.querySelector('p').after(tools);
      for (const [k, v] of Object.entries(settings)) {
        if (typeof v === 'boolean') input(k).checked = v;
        else input(k).value = Array.isArray(v) ? v.join('\n') : v;
      }
      const refresh = () => {
        const list = controls.querySelector('[data-documents]');
        list.replaceChildren();
        documents.forEach(({ title, text }, index) => {
          const row = node('details');
          row.append(
            node('summary', title),
            node('pre', text),
            button('Remove reference', () => {
              documents.splice(index, 1);
              refresh();
            }),
          );
          list.append(row);
        });
      };
      refresh();
      const feedback = node('p');
      feedback.setAttribute('role', 'status');
      const picker = controls.querySelector('[type=file]');
      picker.onchange = async () => {
        const file = picker.files[0];
        if (!file) return;
        try {
          if (file.size > 10 * 1024 * 1024) throw Error('Choose a manual under 10 MB.');
          const ext = file.name.split('.').pop().toLowerCase();
          const sections =
            ext === 'pdf'
              ? await pdfSections(file)
              : ['docx', 'xlsx'].includes(ext)
                ? await officeSections(file, ext)
                : [{ text: await file.text() }];
          const text = sections.map((s) => s.text || s.rows.map((r) => r.join(' ')).join('\n')).join('\n');
          if (text.length > 120000) throw Error('Split this manual into smaller sections.');
          input('title').value = file.name;
          input('text').value = text;
          feedback.textContent = 'Review the extracted text, then save.';
        } catch (e) {
          feedback.textContent = e.message;
        }
      };
      const save = button('Save research settings', async () => {
        save.disabled = true;
        try {
          const pending = documents.slice();
          if (input('title').value || input('text').value)
            pending.push({ title: input('title').value.trim(), text: input('text').value.trim() });
          const values = {};
          for (const k of Object.keys(settings))
            values[k] = input(k).type === 'checkbox' ? input(k).checked : input(k).value.trim();
          values.attempts = Number(values.attempts);
          values.topics = values.topics
            .split('\n')
            .map((t) => t.trim())
            .filter(Boolean);
          const saved = await request('configure', { settings: values, documents: pending });
          documents.splice(0, documents.length, ...saved.documents);
          refresh();
          input('title').value = input('text').value = picker.value = '';
          status.textContent = 'Research mode · ' + values.mode + ' · ' + documents.length + ' manuals';
          feedback.textContent = 'Research settings saved.';
        } catch (e) {
          feedback.textContent = e.message;
        } finally {
          save.disabled = false;
        }
      });
      controls.append(save, feedback);
      panel.append(controls);
    }
    if (adminView) return;
    panel.append(node('h3', 'Workflow changes and recent checks'));
    if (!data.reports.length)
      panel.append(
        node('p', 'Run a supervised task with project learning enabled to record its steps here.'),
      );
    for (const row of data.reports) {
      const report = row.report;
      const detail = node('details');
      detail.append(
        node(
          'summary',
          row.name + ' · ' + report.status + ' · ' + describeUpdate({ ...report, state: row.state }),
        ),
        node(
          'p',
          new Date(row.recorded_at).toLocaleString() +
            ' · ' +
            (report.actor || 'QA') +
            (report.reviewer ? ' · Reviewed by ' + report.reviewer : ''),
        ),
        node('p', report.goal),
        node('p', report.guidance),
      );
      const list = node('ol');
      for (const action of report.actions)
        list.append(node('li', action.label + (action.reason ? ' — ' + action.reason : '')));
      detail.append(list);
      for (const item of report.findings) detail.append(node('p', item.status + ' · ' + item.observed));
      const evidence = node('div');
      evidenceList(evidence, report, { ...report, state: row.state });
      detail.append(evidence);
      if (row.state === 'pending') {
        detail.append(
          node('h4', 'Proposed steps based on revision ' + report.base.revision),
          node('pre', row.candidate),
        );
        if (data.manager)
          for (const action of ['approve', 'reject'])
            detail.append(
              button(action === 'approve' ? 'Approve new revision' : 'Reject changes', async () => {
                try {
                  await request(action, { id: row.id });
                  if (root.contains(panel)) await researchPanel(root, api, target);
                } catch (e) {
                  status.textContent = e.message;
                }
              }),
            );
      }
      panel.append(detail);
    }
  } catch (e) {
    status.textContent = e.message;
  }
}

export async function workflowPicker(api, target) {
  const select = document.querySelector('#savedWorkflow');
  const save = document.querySelector('#saveWorkflow');
  select.replaceChildren(new Option('New task', ''));
  select.onchange = null;
  save.checked = false;
  save.disabled = true;
  const data = await api('research', { action: 'workflows', target });
  if (document.querySelector('#desktopPath').value !== target) return;
  save.disabled = !data.learn;
  save.checked = data.learn;
  const choices = new Map();
  for (const row of data.workflows) {
    choices.set(row.name, row);
    select.add(new Option(row.name + ' · v' + row.library.revision, row.name));
  }
  select.onchange = () => {
    const report = choices.get(select.value);
    const set = (id, value) => {
      document.getElementById(id).value = value || '';
    };
    set('workflowName', select.value);
    set('routeGoal', report?.goal);
    set('taskData', report?.fields.map((key) => key + ' = ').join('\n'));
    set('taskDestination', report?.destination);
    set('taskExpected', report?.expected);
    document.querySelector('#taskRejection').checked = !!report?.rejection;
    document.querySelector('#taskSandbox').checked = document.querySelector('#routeVision').checked = false;
  };
}
