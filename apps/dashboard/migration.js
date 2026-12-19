const $ = (id) => document.getElementById(id);

export function parseAliases(text) {
  const aliases = Object.create(null);
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const pair = line.split('=').map((part) => part.trim());
    if (pair.length !== 2 || !pair[0] || pair[0].length>120 || /["\x00-\x1f]/.test(pair[0]) || !pair[1])
      throw Error('Alias line ' + (index + 1) + ' must use name = folder path.');
    const parts = pair[1].split('|').map((part) => part.trim());
    const [path, inputs] = parts;
    if (!path || parts.length > 2)
      throw Error('Alias line ' + (index + 1) + ' must use name = folder path | First, Second.');
    (aliases[path] ??= []).push(inputs !== undefined
      ? { name: pair[0], parameters: inputs.split(',').map((name) => name.trim()) }
      : pair[0]);
  }
  return aliases;
}

export function mountMigration({ api, esc, apply, existing, catalog, refreshCatalog, builderTarget, builderMode }) {
  const dialog = $('migration');
  const notice = $('migrationNotice');
  const picker = $('migrationFiles');
  const list = $('caseList');
  const preview = $('casePreview');
  const search = $('caseSearch');
  const filter = $('caseFilter');
  const cases = [];
  let current,
    tools,
    startNew,
    busy = false;
  let revision = 0;
  let checking = false;
  let unavailable = false;
  const target = $('migrationTarget');
  let verified;
  let request = 0;
  const selectedApp = () => {
    if (startNew && !target.value) return { kind: 'unselected' };
    const id = startNew ? target.value : builderTarget?.();
    if (!catalog) return undefined;
    return catalog().find((app) => app.target === id) ?? { kind: 'missing' };
  };
  // The probe supersedes the catalog entry it started with. Later catalog
  // observations can revoke that result, but cannot establish readiness.
  function reconcileVerification(app, refreshed = false) {
    if (!verified) return;
    if (!app?.remote || app.kind !== 'windows' || app.target !== verified.target) {
      verified = undefined;
    } else if (refreshed || app !== verified.entry || app.backend !== verified.catalogBackend) {
      if (app.backend !== verified.backend) verified = undefined;
      else {
        verified.entry = app;
        verified.catalogBackend = app.backend;
      }
    }
  }
  const currentApp = () => {
    const app = selectedApp();
    const wasVerified = !!verified;
    reconcileVerification(app);
    if (app?.remote && app.kind === 'windows') {
      if (wasVerified && !verified && startNew) populateTargets();
      const backend = verified?.backend ?? (app.backend === 'uia2' ? 'uia2' : undefined);
      return { ...app, backend };
    }
    if (unavailable && app?.kind === 'windows') return { ...app, remote: true, backend: undefined };
    return app;
  };
  function base() {
    const app = currentApp();
    if (app?.kind === 'missing') throw Error(tools.missingTargetIssue);
    const text = startNew ? '' : existing();
    const issue = tools.existingTabIssue(text, app, builderMode?.());
    if (issue) throw Error('Existing requirements: ' + issue);
    return text;
  }
  target.onchange = async () => {
    verified = undefined;
    render();
    const app = selectedApp();
    if (app?.remote && app.kind === 'windows') {
      await refresh();
      populateTargets();
      render();
    } else request++;
  };
  const selected = () => cases.filter((item) => item.selected);
  const title = (item) =>
    [item.id, item.title].filter(Boolean).join(' · ') || item.steps || item.expected || item.source;

  async function refresh(checkBackend = true) {
    const attempt = ++request;
    if (checkBackend) verified = undefined;
    try {
      await refreshCatalog();
      if (attempt !== request) return;
      const app = selectedApp();
      reconcileVerification(app, true);
      if (checkBackend && app?.remote && app.kind === 'windows') {
        const catalogBackend = app.backend;
        const { backend } = await api('learn/backend', { target: app.target });
        if (attempt !== request) return;
        verified = { target: app.target, backend, entry: app, catalogBackend };
        reconcileVerification(selectedApp());
      }
      unavailable = false;
    } catch {
      if (attempt !== request) return;
      verified = undefined;
      unavailable = true;
      notice.textContent = 'Unable to verify the Windows backend. Reopen migration to retry.';
    }
  }

  function populateTargets() {
    $('migrationTargetLabel').hidden = !startNew || !catalog;
    if (startNew && catalog) {
      reconcileVerification(selectedApp());
      const previous = target.value;
      const apps = catalog();
      const options = apps.map((app) => {
        const backend = app.remote ? (verified?.target === app.target ? verified.backend : undefined) : app.backend;
        const label = [app.label, app.runner, !unavailable && backend?.toUpperCase()].filter(Boolean).join(' · ');
        return new Option(label, app.target);
      });
      target.replaceChildren(new Option('Choose during setup', ''), ...options);
      if (apps.some((app) => app.target === previous)) target.value = previous;
    }
  }

  async function open(fresh) {
    startNew = fresh;
    revision++;
    if (unavailable) notice.textContent = '';
    if (refreshCatalog) await refresh();
    populateTargets();
    try {
      tools = await import('./migration-cases.js');
      render();
    } catch (error) {
      picker.disabled = true;
      notice.textContent = error.message;
    }
    if (!dialog.open) dialog.showModal();
  }
  $('migrate').onclick = () => open(true);
  $('migrateDocs').onclick = () => open(false);
  $('closeMigration').onclick = () => dialog.close();

  function filtered() {
    const query = search.value.toLowerCase().trim();
    return cases.filter(
      (item) =>
        (!filter.value || item.status === filter.value) &&
        [item.source, title(item), item.steps, item.expected, item.prerequisites, item.script]
          .join(' ')
          .toLowerCase()
          .includes(query),
    );
  }

  function count() {
    revision++;
    const batch = selected();
    let summary = batch.length + ' selected';
    let invalid = false;
    try {
      const text = tools.batchText(base(), batch);
      summary += ' · ' + text.split('\n').filter((s) => s.trim()).length + '/16 scenarios';
    } catch (error) {
      summary += ' · ' + error.message;
      invalid = true;
    }
    $('batchCount').textContent = summary;
    $('applyBatch').textContent = startNew ? 'Start campaign setup' : 'Append to requirements';
    $('applyBatch').disabled = busy || invalid || !batch.length;
    let plans;
    try {
      plans = tools.batchPlans(base(), cases);
    } catch (error) {
      $('planBatches').disabled = $('saveManifest').disabled = true;
      $('planSummary').textContent = error.message;
      return;
    }
    $('planBatches').disabled = busy || !plans.length;
    $('saveManifest').disabled = busy || !plans.length;
    $('planSummary').textContent = plans.length
      ? plans.length + ' reviewable campaign plan' + (plans.length === 1 ? '' : 's') + ' ready'
      : 'No ready cases to plan.';
  }

  function show(item) {
    current = item;
    for (const button of list.querySelectorAll('button'))
      button.setAttribute('aria-current', cases[button.dataset.index] === item ? 'true' : 'false');
    if (!item) return preview.replaceChildren();
    const original = [
      item.prerequisites && 'Preconditions: ' + item.prerequisites,
      item.steps && 'Steps: ' + item.steps,
      item.expected && 'Expected: ' + item.expected,
    ]
      .filter(Boolean)
      .join('\n');
    preview.innerHTML = `<strong>${esc(title(item))}</strong><small>${esc(item.source)}</small>
      <pre>${esc(original)}</pre>
      <p id="caseIssue" role="status">${esc(item.issue || item.related || item.note || '')}</p>
      <label>Proposed scenario<textarea id="caseEdit" rows="2" maxlength="12000" ${item.staged ? 'readonly' : ''}></textarea></label>
      <small>Separate steps with | and end with an assertion, e.g. click Add to cart | see $13.75</small>
      <button class="light" id="reviewCase">${item.staged ? 'Return to queue' : 'Confirm reviewed scenario'}</button>`;
    if (item.sourceMap != null) {
      $('caseEdit').readOnly = true;
      if (!item.staged) $('reviewCase').remove();
    }
    const edit = $('caseEdit');
    edit.oninput = () => {
      item.draft = edit.value;
      item.selected = false;
      item.status = 'Review';
      const row = list.querySelector('[aria-current=true]');
      row.querySelector('small').textContent = 'Review · ' + item.source;
      updateCounts();
      $('caseIssue').textContent =
        tools.problem(edit.value, currentApp()) || 'Confirm your changes before adding this case.';
      const box = row.parentElement.querySelector('input');
      box.checked = false;
      box.disabled = true;
      count();
    };
    edit.value = item.draft ?? item.script;
    if (!$('reviewCase')) return;
    $('reviewCase').onclick = () => {
      if (item.staged) item.staged = false;
      else {
        const issue = tools.problem(edit.value, currentApp());
        if (issue) {
          $('caseIssue').textContent = issue;
          return;
        }
        item.script = edit.value.trim();
        delete item.draft;
        item.reviewed = true;
      }
      render();
    };
    preview.scrollTop = 0;
  }

  function updateCounts() {
    $('migrationCounts').textContent = ['Ready', 'Review', 'Duplicate', 'Added']
      .map((status) => cases.filter((item) => item.status === status).length + ' ' + status)
      .join(' · ');
  }
  function render() {
    tools.classify(cases, currentApp());
    $('migrationReview').hidden = !cases.length;
    updateCounts();
    const visible = filtered();
    list.innerHTML =
      visible
        .map((item) => {
          const index = cases.indexOf(item);
          return `<div class="case-row">
        <input type="checkbox" data-index="${index}" aria-label="Select ${esc(title(item))}"
          ${item.selected ? 'checked' : ''} ${item.status !== 'Ready' || item.draft != null ? 'disabled' : ''}/>
        <button data-index="${index}">${esc(title(item).slice(0, 95))}<small>${item.status} · ${esc(item.source)}</small></button>
      </div>`;
        })
        .join('') || '<p>No matching cases.</p>';
    show(visible.includes(current) ? current : visible[0]);
    count();
  }
  list.onclick = (event) => {
    const button = event.target.closest('button');
    if (button) show(cases[button.dataset.index]);
  };
  list.onchange = (event) => {
    const item = cases[event.target.dataset.index];
    item.selected = event.target.checked;
    show(item);
    count();
  };
  search.oninput = filter.onchange = () => {
    list.scrollTop = 0;
    render();
  };

  $('uftFolder').onchange = picker.onchange = async (event) => {
    const folder = event.target === $('uftFolder');
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length) return;
    const bindings = folder ? $('uftBindings').value : '';
    if (folder) $('uftBindings').value = '';
    const aliases = folder ? $('uftAliases').value : '';
    if (folder) $('uftAliases').value = '';
    tools ??= await import('./migration-cases.js');
    if (!folder && files.length > 20) {
      notice.textContent = 'Choose up to 20 files at once.';
      return;
    }
    const messages = [];
    busy = $('uftFolder').disabled = picker.disabled = $('clearMigration').disabled = true;
    count();
    try {
      for (const file of folder ? [{name:'UFT project'}] : files) {
        notice.textContent = 'Reading ' + file.name + '…';
        try {
          const result = folder
            ? await (await import('./uft.js')).readUft(files, $('uftData').files[0], parseAliases(aliases), bindings)
            : /\.json$/i.test(file.name)
            ? { cases: await tools.restoreQueue(file), warnings: [] }
            : await tools.readCases(file);
          if (cases.length + result.cases.length > 1000)
            throw Error('Save this queue and start another. The limit is 1,000 cases.');
          if (tools.saveQueue([...cases, ...result.cases]).length > 4000000)
            throw Error('Split large cases into smaller queues.');
          cases.push(...result.cases);
          messages.push(...result.warnings);
        } catch (error) {
          messages.push(
            error.message.startsWith(file.name) ? error.message : file.name + ' — ' + error.message,
          );
        }
      }
    } finally {
      busy = $('uftFolder').disabled = picker.disabled = $('clearMigration').disabled = false;
      notice.textContent = messages.join('\n');
      search.value = filter.value = '';
      render();
    }
  };

  $('clearSelection').onclick = () => {
    for (const item of cases) item.selected = false;
    render();
  };
  $('nextBatch').onclick = () => {
    const batch = [];
    for (const item of cases) item.selected = false;
    for (const item of filtered()) {
      if (item.status !== 'Ready' || item.draft != null) continue;
      try {
        tools.batchText(base(), [...batch, item]);
      } catch {
        break;
      }
      item.selected = true;
      batch.push(item);
    }
    current = batch[0];
    render();
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  };
  // Live runner evidence can change while the review dialog is open.
  async function readinessChanged(items = cases) {
    if (checking || busy) return true;
    if (refreshCatalog && currentApp()?.kind === 'windows') {
      const before = revision;
      const id = currentApp().target;
      const hasTabs = (!startNew && tools.hasTabCheck(existing(), builderMode?.())) ||
        items.some((item) => item.status === 'Ready' && tools.hasTabCheck(item.script));
      checking = true;
      await refresh(hasTabs);
      checking = false;
      if (!dialog.open) return true;
      if (revision !== before || busy) {
        populateTargets();
        render();
        return true;
      }
      const removed = currentApp()?.target !== id;
      populateTargets();
      // A failed refresh revokes tab verification. Other checks can still
      // use the cached target unless the target itself changed.
      if (removed || (hasTabs && unavailable)) {
        render();
        if (removed) notice.textContent = 'Campaign target changed. Review the target before continuing.';
        return true;
      }
    }
    try {
      base();
    } catch (error) {
      render();
      notice.textContent = error.message;
      return true;
    }
    const previous = new Map(cases.map((item) => [item, item.status]));
    tools.classify(cases, currentApp());
    const changed = (item) => item.status !== previous.get(item);
    if (!cases.some(changed)) return false;
    render();
    // Only changes within the requested batch should interrupt an apply.
    if (!items.some(changed)) return false;
    notice.textContent = 'Case readiness changed. Review the updated cases before continuing.';
    return true;
  }
  $('planBatches').onclick = async () => {
    if (await readinessChanged()) return;
    const plans = tools.batchPlans(base(), cases);
    if (!plans.length) return;
    for (const item of cases) item.selected = false;
    search.value = filter.value = '';
    for (const item of plans[0].cases) item.selected = true;
    current = plans[0].cases[0];
    notice.textContent =
      'Plan 1 of ' + plans.length + ' selected. Add it to campaign setup, then return and choose the next plan.';
    render();
  };
  $('saveManifest').onclick = async () => {
    if (await readinessChanged()) return;
    const data = JSON.stringify(tools.planManifest(base(), cases), null, 2);
    const link = document.createElement('a');
    link.download = 'qa-migration-manifest.json';
    link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  $('applyBatch').onclick = async () => {
    try {
      if (await readinessChanged(selected())) return;
      const batch = selected();
      apply(tools.batchText(base(), batch), startNew, currentApp());
      for (const item of batch) item.staged = true;
      dialog.close();
    } catch (error) {
      notice.textContent = error.message;
    }
  };
  $('saveMigration').onclick = () => {
    const data = tools.saveQueue(cases);
    if (data.length > 4000000) {
      notice.textContent = 'Queue too large to reopen. Shorten your edits before saving.';
      return;
    }
    const link = document.createElement('a');
    link.download = 'qa-migration.json';
    link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  $('clearMigration').onclick = () => {
    if (!confirm('Remove all cases from this queue? Existing campaign drafts will stay unchanged.')) return;
    $('uftData').value = '';
    $('uftBindings').value = '';
    cases.length = 0;
    search.value = filter.value = notice.textContent = '';
    render();
  };
}
