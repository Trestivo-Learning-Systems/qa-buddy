const $ = (s) => document.querySelector(s);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function table(columns, rows) {
  if (!rows.length) return el('p', 'No evidence recorded yet.', 'muted');
  const wrapper = el('div', undefined, 'intelTable'),
    grid = el('table');
  for (const [index, values] of [columns, ...rows].entries()) {
    const row = el('tr');
    for (const value of values) row.append(el(index ? 'td' : 'th', String(value ?? '—')));
    grid.append(row);
  }
  wrapper.append(grid);
  return wrapper;
}
const value = (m) => (m.value === null ? '—' : m.value + '%');
function download(name, text, type) {
  const link = el('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function handbook(data) {
  const literal = (text) =>
    String(text)
      .replace(/[\r\n]+/g, ' · ')
      .replace(/[\\`*_[\]#|<>]/g, (c) => '\\' + c);
  const section = ({ title, columns, rows }) =>
    [
      '## ' + title,
      '',
      columns.join(' | '),
      columns.map(() => '---').join(' | '),
      ...rows.map((row) => row.map(literal).join(' | ')),
      '',
    ].join('\n');
  return [
    '# Application handbook',
    literal(data.target),
    new Date().toISOString(),
    'Observed results are evidence. Only entries in Approved business rules record approved intent. Assertions are test expectations.',
    section({
      title: 'Knowledge measures',
      columns: ['Measure', 'Value', 'Basis'],
      rows: data.metrics.map((m) => [m.name, value(m), m.basis]),
    }),
    ...data.sections.map(section),
  ].join('\n\n');
}
// A random receipt limits progress, Stop and selection to this launch.
export async function openWindows(api, path, input, container) {
  const discoveryId = crypto.randomUUID();
  const control = (extra) =>
    api('intelligence', {
      target: input.target,
      discoveryId,
      action: 'discovery',
      ...extra,
    });
  const panel = el('div', undefined, 'card');
  const status = el('p', 'Waiting for an approved Windows window…');
  const candidates = el('div', undefined, 'actions');
  const stop = el('button', 'Stop discovery', 'light');
  stop.type = 'button';
  let done = false,
    timer,
    last,
    stopping = false;
  stop.onclick = () => {
    stopping = stop.disabled = true;
    status.textContent = 'Stopping discovery and checking cleanup…';
    control({ stop: true }).catch(() => {});
  };
  const leave = () => {
    if (!done) stop.click();
  };
  window.addEventListener('hashchange', leave);
  async function poll() {
    try {
      const state = await control(stopping ? { stop: true } : {});
      if (done || stopping) return;
      const choices = state.choices || [];
      status.textContent = choices.length
        ? 'Multiple owned windows. Focus the intended window on the runner, then select it here.'
        : 'Waiting for stable controls. Keep the approved window in front on the runner.';
      if (state.backend)
        status.textContent +=
          ' ' +
          state.backend.toUpperCase() +
          ' · ' +
          state.elapsedMs +
          ' ms · ' +
          state.candidates +
          ' candidates';
      if (last === JSON.stringify(choices)) return;
      last = JSON.stringify(choices);
      candidates.replaceChildren();
      for (const { number, active } of choices) {
        const button = el('button', 'Window ' + number + (active ? ' · active' : ''));
        button.type = 'button';
        button.disabled = !active;
        button.onclick = async () => {
          button.disabled = true;
          try {
            await control({ choice: number });
          } catch (error) {
            status.textContent = error.message;
            last = null;
          }
        };
        candidates.append(button);
      }
    } catch {
      // The launch request owns the final error and cleanup result.
    } finally {
      if (!done) timer = setTimeout(poll, 450);
    }
  }
  panel.append(status, candidates, stop);
  container.append(panel);
  timer = setTimeout(poll, 350);
  try {
    return await api(path, { ...input, discoveryId });
  } finally {
    done = true;
    clearTimeout(timer);
    window.removeEventListener('hashchange', leave);
    panel.remove();
  }
}

export async function reviewWindows(api, target, preview) {
  const { receipt, map, recognized, drift, diagnostic } = preview;
  const dialog = el('dialog', undefined, 'inventoryReview');
  dialog.setAttribute('aria-label', 'Review Windows inventory');
  dialog.append(
    el('h2', 'Review Windows inventory'),
    el(
      'p',
      'Check action labels and control IDs for private data before sharing. This preview expires in five minutes.',
    ),
  );
  if (diagnostic)
    dialog.append(
      el(
        'p',
        diagnostic.backend.toUpperCase() +
          ' · inspect · ' +
          diagnostic.elapsedMs +
          ' ms · ' +
          diagnostic.candidates +
          ' candidates · cleanup ' +
          diagnostic.cleanup,
      ),
    );
  if (recognized) dialog.append(el('p', 'The opening window matches a reviewed inventory.'));
  if (drift)
    dialog.append(
      el(
        'p',
        'The opening window differs from the last inventory. Check the application version, runner and controls. Removed IDs · ' +
          (drift.removed.join(', ') || 'none') +
          '. Added IDs · ' +
          (drift.added.join(', ') || 'none') +
          '.',
      ),
    );
  for (const screen of map.screens) {
    dialog.append(
      el(
        'h3',
        screen.path +
          ' · ' +
          screen.heading +
          (screen.truncated || screen.partial ? ' · Partial coverage' : ''),
      ),
    );
    dialog.append(
      table(
        ['Control', 'Action', 'ID', 'Enabled'],
        screen.controls.map((c) => [c.controlType, c.name, c.automationId, c.enabled ? 'Yes' : 'No']),
      ),
    );
  }
  if (map.edges.length)
    dialog.append(
      table(
        ['From', 'Action', 'To'],
        map.edges.map((e) => [e.from, e.label, e.to]),
      ),
    );
  for (const b of map.boundaries)
    dialog.append(el('p', [b.from, b.label, b.reason].filter(Boolean).join(' · ')));
  const discard = el('button', 'Discard', 'light'),
    accept = el('button', 'Share reviewed map');
  discard.onclick = () => dialog.close('discard');
  accept.onclick = () => dialog.close('accept');
  const buttons = el('div', undefined, 'actions');
  buttons.append(discard, accept);
  dialog.append(buttons);
  document.body.append(dialog);
  await new Promise((resolve) => {
    dialog.onclose = resolve;
    dialog.showModal();
  });
  dialog.remove();
  const confirm = dialog.returnValue === 'accept';
  const data = await api('intelligence', {
    action: confirm ? 'acceptScan' : 'discardScan',
    target,
    receipt,
    confirm,
  });
  return { data, confirm };
}

import { researchPanel } from './research-ui.js';
export async function renderIntelligence(api, apps, draft, member) {
  const target = $('#intelTarget'),
    status = $('#intelStatus'),
    body = $('#intelBody');
  const selected = target.dataset.requested || target.value;
  delete target.dataset.requested;
  target.replaceChildren(
    ...apps.map((a) => new Option(a.label === a.target ? a.target : a.label + ' · ' + a.target, a.target)),
  );
  if (apps.some((a) => a.target === selected)) target.value = selected;
  async function act(action = 'report', params = {}) {
    const current = target.value;
    $('#researchPanel').hidden = member?.role === 'viewer';
    if (member?.role !== 'viewer') void researchPanel($('#researchBody'), api, current);
    const app = apps.find((a) => a.target === current);
    $('#sessionInventory').hidden = !app;
    $('#scanForm').hidden = app?.kind !== 'web' || app.remote;
    status.textContent =
      action === 'inventory'
        ? 'Inspecting controls…'
        : action === 'scan'
          ? 'Inspecting visible links…'
          : 'Loading evidence…';
    target.disabled = true;
    $('#intelActions').disabled = true;
    body.inert = true;
    try {
      const input = { target: current, action, ...params };
      let data =
        action === 'inventory' && app?.kind === 'windows'
          ? await openWindows(api, 'intelligence', input, $('#intelOpening'))
          : await api('intelligence', input);
      if (current !== target.value || location.hash !== '#intelligence') return;
      if (data.preview) {
        const reviewed = await reviewWindows(api, current, data.preview);
        paint(reviewed.data);
        status.textContent = reviewed.confirm ? 'Reviewed inventory shared.' : 'Inventory discarded.';
        return;
      }
      paint(data);
      const signalAction = ['signal', 'confirmSignal', 'revokeSignal'].includes(action);
      if (signalAction || ['publish', 'sync'].includes(action)) {
        const panel = body.querySelector(signalAction ? '#signals' : '#confluence');
        if (signalAction) {
          panel.querySelector('[aria-label="Risk to link"]').value = params.source + '\u0000' + params.reference.trim();
          if (params.flow) panel.querySelector('[aria-label="Workflow to confirm"]').value = params.flow;
        }
        panel.open = true;
        panel.scrollIntoView();
      }
      if (action === 'contribute') {
        const notes = [...body.querySelectorAll('details')].find((d) =>
          d.firstElementChild.textContent.startsWith('Team notes'),
        );
        notes.open = true;
        notes.scrollIntoView();
      }
      status.textContent =
        action === 'scan'
          ? data.scan.screens.length + ' screens inspected.'
          : 'Updated ' + new Date().toLocaleTimeString();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      target.disabled = false;
      $('#intelActions').disabled = false;
      body.inert = false;
    }
  }
  function command(text, callback) {
    const b = el('button', text, 'light');
    b.type = 'button';
    b.onclick = callback;
    return b;
  }
  function paint(data) {
    body.replaceChildren();
    const actions = el('div', undefined, 'actions');
    actions.append(
      command('Save checkpoint', () => act('checkpoint')),
      command('Download handbook', () =>
        download('application-handbook.md', handbook(data), 'text/markdown'),
      ),
      command('Download evidence', () =>
        download('application-knowledge.json', JSON.stringify(data, null, 2), 'application/json'),
      ),
    );
    const jump = el('select');
    jump.setAttribute('aria-label', 'Jump to knowledge section');
    jump.add(new Option('Jump to section…', ''));
    actions.prepend(jump);
    body.append(actions);
    if (data.scan?.native)
      body.append(
        el(
          'p',
          data.scan.screens.length +
            ' distinct views across ' +
            data.scan.sessions +
            ' sessions. Coverage counts recorded actions among discovered enabled controls. Unseen windows are unknown.',
        ),
      );
    if (data.inventories?.length && member?.role !== 'tester' && member?.role !== 'viewer') {
      const history = el('details');
      history.append(el('summary', 'Windows inventories'));
      for (const scan of data.inventories) {
        const row = el('div', undefined, 'actions');
        row.append(
          el('span', new Date(scan.at).toLocaleString()),
          command('Revoke inventory', () => act('retireScan', { scanId: scan.id })),
        );
        history.append(row);
      }
      body.append(history);
    }
    const groups = [];
    jump.onchange = () => {
      const group = groups[jump.selectedIndex - 1];
      if (!group) return;
      group.open = true;
      group.firstElementChild.focus();
      group.scrollIntoView({ block: 'start' });
      jump.selectedIndex = 0;
    };
    const grid = el('div', undefined, 'knowledgeMetrics');
    for (const m of data.metrics) {
      const tile = el('article', undefined, 'card');
      const prev = data.history.at(-1)?.metrics.find((p) => p.name === m.name);
      tile.append(el('b', m.name), el('strong', value(m)), el('small', m.n + ' / ' + m.d + ' · ' + m.basis));
      if (prev) tile.append(el('small', 'Last checkpoint · ' + value(prev)));
      grid.append(tile);
    }
    body.append(grid);
    function group(title, open = false) {
      const details = el('details', undefined, 'card');
      details.open = open;
      details.append(el('summary', title));
      jump.add(new Option('Go to · ' + title));
      groups.push(details);
      body.append(details);
      return details;
    }
    group('Measurement history · last 20 checkpoints').append(
      table(
        ['Checkpoint', ...data.metrics.map((m) => m.name)],
        data.history.map((e) => [new Date(e.at).toLocaleString(), ...e.metrics.map(value)]),
      ),
    );
    const paths = (data.scan?.screens || []).filter((s) => s.journey?.length);
    if (paths.length) {
      const route = group('Create a test from a mapped route');
      const destination = el('select'),
        expected = el('input'),
        preview = el('p'),
        error = el('small');
      destination.setAttribute('aria-label', 'Mapped destination');
      expected.placeholder = 'Expected visible text';
      expected.maxLength = 240;
      for (const path of paths) destination.add(new Option(path.path, path.path));
      destination.onchange = () => {
        preview.textContent = 'Observed navigation · ' + paths[destination.selectedIndex].journey.join(' → ');
        expected.value = '';
      };
      destination.onchange();
      route.append(
        el('p', 'Enter the intended outcome independently. Check the labels in Review before running.'),
        destination,
        preview,
        expected,
        command('Draft route test', async () => {
          try {
            const outcome = expected.value.trim();
            if (!outcome || /[|{}]/.test(outcome))
              throw Error('Enter an expected outcome without steps or variables.');
            const screen = paths[destination.selectedIndex];
            const script = [...screen.journey.map((name) => 'click ' + name), 'see ' + outcome].join(' | ');
            await api('coverage', { target: data.target, mode: 'standard', profiles: [], script });
            if (data.target === target.value && location.hash === '#intelligence')
              draft({
                target: data.target,
                name: ('Route ' + screen.path).slice(0, 80),
                mode: 'standard',
                profiles: [],
                script,
                source: 'docs',
                agent: 'Local',
              });
          } catch (e) {
            error.textContent = e.message;
          }
        }),
        error,
      );
    }
    const quality = group('Quality signals · ' + data.signals.length);
    quality.id = 'signals';
    const source = el('select'),
      ref = el('input'),
      description = el('textarea');
    source.setAttribute('aria-label', 'Signal type');
    for (const [v, t] of [
      ['change', 'Code change'],
      ['defect', 'Customer defect'],
      ['requirement', 'Requirement'],
    ])
      source.add(new Option(t, v));
    ref.placeholder = 'Reference or commit ID';
    ref.setAttribute('aria-label', 'Signal reference');
    ref.maxLength = 120;
    description.placeholder = 'Affected feature or changed file. Include terms used by your tests.';
    description.setAttribute('aria-label', 'Affected feature');
    description.maxLength = 800;
    const risk = el('select'), workflow = el('select');
    risk.setAttribute('aria-label', 'Risk to link');
    workflow.setAttribute('aria-label', 'Workflow to confirm');
    for (const signal of data.signals)
      risk.add(new Option(signal.source + ' · ' + signal.reference, signal.source + '\u0000' + signal.reference));
    for (const item of data.workflows)
      workflow.add(new Option(item.name + ' · ' + item.project, item.flow));
    quality.append(
      el(
        'p',
        'Highest priority first. Review confirmed links and up to five suggestions per signal.',
      ),
      table(
        ['Signal', 'Evidence', 'Potential regression tests'],
        data.signals
          .map((s) => [
            s.source + ' · ' + s.reference + ' · ' + s.note,
            s.evidence + (s.suggestedEvidence !== s.evidence ? '\nSuggested: ' + s.suggestedEvidence : ''),
            s.candidates.map((w) => w.name + (w.confirmed ? ' · confirmed · ' + w.state : '') + (w.terms.length ? ' (' + w.terms.join(', ') + ')' : '')).join('\n') || 'Test needed',
          ]),
      ),
      el('p', 'Confirm a link only after reviewing the requirement or defect and its intended workflow. Suggested matches are not coverage evidence.'),
      risk,
      workflow,
      command('Confirm workflow link', () => {
        const [source, reference] = risk.value.split('\u0000');
        return act('confirmSignal', { source, reference, flow: workflow.value });
      }),
      command('Revoke workflow link', () => {
        const [source, reference] = risk.value.split('\u0000');
        return act('revokeSignal', { source, reference, flow: workflow.value });
      }),
      source,
      ref,
      description,
      command('Add or update signal', () =>
        act('signal', { source: source.value, reference: ref.value, note: description.value }),
      ),
      el('h3', 'Risk coverage'),
      el('p', 'Current pass means a linked workflow has passing evidence from the last 30 days. Unlinked risks and missing evidence remain visible.'),
      table(
        ['Workflow', 'Lane', 'Evidence state', 'Last observed'],
        data.coverage.map((item) => [item.name, item.project, item.state, item.latest || 'Never']),
      ),
      data.signalHistory?.length
        ? el(
            'p',
            'Traceability history · ' +
              data.signalHistory
                .slice(-5)
                .map((item) => item.kind === 'signalLink' ? 'confirmed ' + item.reference : 'revoked ' + item.reference)
                .join(' · '),
          )
        : el('p', 'No traceability decisions recorded.'),
    );
    const confluence = group(
      'Confluence Cloud · ' +
        (data.confluence?.page ? 'Linked' : data.confluence ? 'Review setup' : 'Optional'),
    );
    confluence.id = 'confluence';
    const link = data.confluence;
    if (!link || link.blocked)
      confluence.append(
        el(
          'p',
          link
            ? 'The configured site or space changed. Check the saved page link.'
            : 'Download the handbook locally or see Guide → Confluence to enable publishing.',
        ),
      );
    else {
      confluence.append(el('p', link.site + ' · Space ' + link.space));
      if (link.page) {
        const a = el('a', 'Open handbook · version ' + link.version + ' ↗');
        a.href = link.site + '/wiki/pages/viewpage.action?pageId=' + link.page;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        confluence.append(
          a,
          el(
            'p',
            link.automatic
              ? 'Automatic updates enabled. New notes and observations will be published.'
              : 'Manual updates only.',
          ),
        );
      }
      if (link.error) confluence.append(el('p', link.error));
      const consent = el('input'),
        label = el('label');
      consent.type = 'checkbox';
      label.append(consent, ' I reviewed the handbook and approve sharing it in this space.');
      confluence.append(
        label,
        command(link.page ? 'Update page' : 'Publish handbook', () =>
          act('publish', { confirm: consent.checked }),
        ),
      );
      if (link.page)
        confluence.append(
          command(link.automatic ? 'Pause automatic updates' : 'Enable automatic updates', () => {
            if (!link.automatic && !consent.checked) {
              status.textContent = 'Review and approve sharing before enabling updates.';
              consent.focus();
              return;
            }
            act('sync', { enabled: !link.automatic });
          }),
        );
    }
    const notes = group('Contribute to shared knowledge');
    const author = el('input'),
      scope = el('select'),
      message = el('textarea');
    author.placeholder = 'Your name or team';
    author.setAttribute('aria-label', 'Contributor');
    author.maxLength = 80;
    if (member?.name) {
      author.value = member.name;
      author.readOnly = true;
    }
    scope.setAttribute('aria-label', 'Note scope');
    scope.add(new Option('Entire application', ''));
    for (const w of data.workflows) scope.add(new Option(w.name + ' · ' + w.project, w.flow));
    message.setAttribute('aria-label', 'Team note');
    message.placeholder = 'What did you learn? Use synthetic examples only.';
    message.maxLength = 800;
    notes.append(
      el(
        'p',
        'Notes are shared across this installation. Local names are self-reported. Team mode uses the signed-in name. Notes do not approve a business rule or change a test.',
      ),
      author,
      scope,
      message,
      command('Share note', () =>
        act('contribute', { author: author.value, flow: scope.value, note: message.value }),
      ),
    );
    const choices = group(
      'Decision memory · ' + data.defaults.length + ' active defaults',
      !!data.defaults.length,
    );
    choices.append(
      el(
        'p',
        'Exceptions apply once. A default requires a matching workflow, lane, environment and control identity. Revocation affects future choices.',
      ),
    );
    for (const d of data.defaults) {
      const entry = el('div', undefined, 'entry');
      entry.append(
        el(
          'span',
          d.workflow +
            ' · ' +
            (d.environment || 'Unspecified environment') +
            ' · ' +
            d.project +
            ' · ' +
            d.step +
            ' → ' +
            d.selected +
            ' · ' +
            d.note +
            ' · ' +
            d.campaign,
        ),
        command('Revoke default', () => act('revoke', { scope: d.scope })),
      );
      choices.append(entry);
    }
    choices.append(
      table(
        ['Time', 'Event', 'Round', 'Decision', 'Selection', 'Note'],
        data.events
          .slice()
          .reverse()
          .map((e) => [
            new Date(e.at).toLocaleString(),
            e.kind,
            e.campaign ? e.campaign.slice(0, 8) + ' · ' + e.round : '—',
            e.step || e.scope?.slice(0, 8),
            e.selected || e.reason,
            [e.policy, e.note].filter(Boolean).join(' · '),
          ]),
      ),
    );
    const rules = group('Business rule approval · ' + data.rules.length + ' active');
    rules.append(
      el(
        'p',
        'Select a workflow and write the intended business rule. A passing test or operator choice never approves a rule.',
      ),
    );
    for (const rule of data.rules) {
      const entry = el('div', undefined, 'entry');
      entry.append(
        el('span', 'W' + rule.flow.slice(0, 8) + ' · ' + rule.note),
        command('Retire rule', () => act('retire', { rule: rule.id })),
      );
      rules.append(entry);
    }
    if (data.workflows.length) {
      const select = el('select'),
        note = el('textarea'),
        expect = el('p');
      select.setAttribute('aria-label', 'Rule workflow');
      note.setAttribute('aria-label', 'Intended business rule');
      note.maxLength = 800;
      for (const w of data.workflows)
        select.add(new Option('W' + w.flow.slice(0, 8) + ' · ' + w.name + ' · ' + w.project, w.flow));
      select.onchange = () => {
        expect.textContent = 'Test steps · ' + data.workflows[select.selectedIndex].steps.join(' → ');
      };
      select.onchange();
      rules.append(
        select,
        expect,
        note,
        command('Approve business rule', () =>
          act('rule', { flow: select.value, note: note.value, approved: true }),
        ),
      );
    } else rules.append(el('p', 'Save a library test or run a campaign to define a workflow.'));
    const defects = group('Confirmed defects and escapes');
    const defectNote = el('input');
    defectNote.placeholder = 'Affected feature for regression matching';
    defectNote.maxLength = 800;
    defectNote.setAttribute('aria-label', 'Defect description');
    const reference = el('input'),
      observation = el('select');
    reference.placeholder = 'Defect ID';
    reference.maxLength = 120;
    observation.setAttribute('aria-label', 'Detection evidence');
    observation.add(new Option('Select evidence or escape', ''));
    observation.add(new Option('Escaped · identified outside testing', 'escaped'));
    for (const w of data.workflows)
      for (const o of w.observations.filter((o) => !o.passed))
        observation.add(
          new Option(
            'Caught · ' +
              w.name +
              ' · ' +
              w.project +
              ' · ' +
              o.title +
              ' · ' +
              new Date(o.at).toLocaleString(),
            o.id,
          ),
        );
    defects.append(
      el('p', 'Record only confirmed defects. Reusing the same ID updates its classification.'),
      reference,
      defectNote,
      observation,
      command('Record defect', () =>
        act('defect', {
          reference: reference.value,
          note: defectNote.value,
          observation: observation.value,
          outcome: observation.value === 'escaped' ? 'escaped' : 'caught',
        }),
      ),
      table(
        ['Reference', 'Outcome', 'Evidence event'],
        data.defects.map((d) => [d.reference, d.outcome, d.observation]),
      ),
    );
    body.append(
      el('h2', 'Application handbook'),
      el(
        'p',
        'Observations describe actual runs. Approved rules describe intent. Expected outcomes come from test scripts. Unknown permissions need review.',
      ),
    );
    for (const s of data.sections) {
      const details = group(
        s.title + ' · ' + s.rows.length,
        ['Screen inventory', 'Navigation map'].includes(s.title) && !!s.rows.length,
      );
      if (s.title === 'Navigation map' && data.scan?.edges.length) {
        for (const edge of data.scan.edges) {
          const path = el('div', undefined, 'flowDiagram');
          path.append(
            el('strong', edge.from),
            el('span', '→ ' + edge.label + ' →', edge.unverified ? 'branch' : ''),
            el('strong', edge.to),
            el(
              'small',
              edge.from.startsWith('Window ') ? 'Recorded' : edge.unverified ? 'Link only' : 'Verified',
            ),
          );
          details.append(path);
        }
      } else if (s.title === 'Workflow diagrams') {
        for (const w of data.workflows) {
          const flow = el('div', undefined, 'flowDiagram');
          flow.append(el('strong', 'W' + w.flow.slice(0, 8) + ' · ' + w.project));
          for (const step of w.steps) {
            if (step.startsWith('choose ')) {
              const branch = el('div', undefined, 'choiceBranches');
              for (const label of step.slice(7).split(' / '))
                branch.append(el('span', '↳ ' + label, 'branch'));
              flow.append(branch);
            } else flow.append(el('span', '→ ' + step));
          }
          details.append(flow);
        }
      } else details.append(table(s.columns, s.rows));
    }
  }
  target.onchange = () => {
    body.replaceChildren();
    $('#sandboxSession').checked = $('#sandboxScan').checked = false;
    act();
  };
  $('#refreshIntel').onclick = () => act();
  $('#sessionInventory').onsubmit = (event) => {
    event.preventDefault();
    act('inventory', { sandbox: $('#sandboxSession').checked });
  };
  $('#scanForm').onsubmit = (event) => {
    event.preventDefault();
    act('scan', { limit: Number($('#scanLimit').value), sandbox: $('#sandboxScan').checked });
  };
  await act();
}
