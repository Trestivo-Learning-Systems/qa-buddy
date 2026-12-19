const $ = (id) => document.getElementById(id);

function confirmUnsignedWorkflow(source, trace) {
  return confirm('Unsigned UFT workflow. Compare the full source map with the original project. ' +
    'Cancel and reimport if any target or checkpoint is missing or changed.\n\n' +
    source + '\n' + trace + '\n\nHave you verified every target and exact checkpoint?');
}

function controlReviewer() {
  let cancelled = false;
  return (site) => {
    if (cancelled) return;
    const context = 'Workflow: ' + site.projectPath + '\nSource: ' + site.location + ' (' + site.kind + ')' +
      (site.windowPath.length ? '\nWindow path: ' + site.windowPath.join('/') : '') +
      (site.repositoryLoad ? '\nOffline repository load: ' + site.repositoryLoad : '');
    const input = prompt(context + '\nWindows target: ' + site.target +
      '\nEnter one approved ' + site.type + ' AutomationId for this line. Leave blank to skip or cancel to stop reviewing.\n' +
      site.candidates.join(', '));
    if (input === null) cancelled = true;
    const id = input?.trim();
    if (!site.candidates.includes(id)) return;
    return {
      site, controlType: site.type, automationId: id,
      confirmed: confirm(context + '\nConfirm this unique, non-sensitive ' + site.type +
        ' in the approved pinned window for all rows?\nAutomationId: ' + id),
    };
  };
}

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

export function mountMigration({ api, esc, apply, existing, existingMigration, catalog, refreshCatalog, builderTarget, builderMode }) {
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
  let controlEvidence = new Set();
  let evidenceRequest = 0;
  function needsEvidence(app) {
    return app?.kind === 'windows' && app.target &&
      cases.some(item => item.uftRequirements && item.uftTarget === app.target);
  }
  async function refreshControls() {
    const attempt = ++evidenceRequest;
    const app = currentApp();
    controlEvidence = new Set();
    if (!needsEvidence(app)) return;
    try {
      const { verifiedControls } = await import('./uft.js');
      const report = await api('intelligence', { action: 'report', target: app.target });
      if (report?.target !== app.target) return;
      const valid = await verifiedControls(cases, report);
      if (attempt === evidenceRequest && currentApp()?.target === app.target) controlEvidence = valid;
    } catch {
      // Missing or malformed discovery cannot authorize a saved binding.
    }
  }
  // Keep signed rows intact for re-verification. Their trace, assertions and
  // scenario can all contain the same revoked selector.
  function withheld(item) {
    return !!item.uftImportId && (!controlEvidence.has(item) || currentApp()?.target !== item.uftTarget);
  }
  function preventsSave(item) {
    if (item.migrationGap && !item.script && !item.staged && item.uftRequirements == null &&
        !item.steps && !item.sourceMap && !item.expected && !item.uftWindow) return false;
    return withheld(item);
  }
  const prior = () => startNew ? undefined : existingMigration?.();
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
    controlEvidence.clear();
    render();
    const app = selectedApp();
    if (app?.remote && app.kind === 'windows') {
      await refresh();
      populateTargets();
      render();
    } else request++;
    await refreshControls();
    render();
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
      await refreshControls();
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
        (withheld(item) ? [item.source, item.title] :
          [item.source, title(item), item.steps, item.expected, item.prerequisites, item.script])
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
      const text = tools.batchText(base(), batch, prior());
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
      plans = tools.batchPlans(base(), cases, prior());
    } catch (error) {
      $('planBatches').disabled = $('saveManifest').disabled = true;
      $('planSummary').textContent = error.message;
      return;
    }
    $('planBatches').disabled = busy || !plans.length;
    $('saveManifest').disabled = busy || (!plans.length && !cases.some(item => item.staged));
    $('planSummary').textContent = plans.length
      ? plans.length + ' reviewable campaign plan' + (plans.length === 1 ? '' : 's') + ' ready'
      : 'No ready cases to plan.';
  }

  function show(item) {
    current = item;
    for (const button of list.querySelectorAll('button'))
      button.setAttribute('aria-current', cases[button.dataset.index] === item ? 'true' : 'false');
    if (!item) return preview.replaceChildren();
    if (withheld(item)) {
      preview.innerHTML = `<strong>${esc(item.title)}</strong><small>${esc(item.source)}</small>
        <p id="caseIssue" role="status">${esc(item.issue)}</p>
        <p>Workflow details hidden until reviewed controls can be verified.</p>`;
      return;
    }
    const mappedExit = item.sourceMap != null && /^as [\w.-]+: verified-exit /.test(item.script);
    const original = mappedExit ? item.sourceMap + '\nExpected: ' + item.script : [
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
      if (!item.staged && !mappedExit) $('reviewCase').remove();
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
    edit.value = item.sourceMap != null ? item.script : item.draft ?? item.script;
    if (!$('reviewCase')) return;
    $('reviewCase').onclick = async () => {
      if (item.staged) {
        try {
          const commit = await tools.prepareStaging(cases, [item], false);
          commit();
        } catch (error) {
          notice.textContent = error.message;
          return;
        }
      }
      else {
        const scenario = item.sourceMap != null ? item.script : edit.value;
        const issue = tools.problem(scenario, currentApp());
        if (issue) {
          $('caseIssue').textContent = issue;
          return;
        }
        if (item.sourceMap == null) item.script = scenario.trim();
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
    tools.classify(cases, currentApp(), controlEvidence);
    $('saveMigration').disabled = busy || cases.some(preventsSave);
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
    const csv = folder && $('uftData').files[0];
    const exitReview = folder && { app: currentApp(), profile: $('exitProfile').value.trim(),
      label: $('exitLabel').value, id: $('exitId').value.trim(), confirmed: $('exitConfirm').checked };
    if (folder) $('exitConfirm').checked = false;
    const bindings = folder ? $('uftBindings').value : '';
    const review = folder && $('uftReviewControls').checked ? controlReviewer() : undefined;
    if (folder) $('uftReviewControls').checked = false;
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
          let discovery;
          if (review) {
            const app = currentApp();
            if (app?.kind !== 'windows' || !app.target)
              throw Error('Select a Windows campaign target before reviewing controls.');
            discovery = await api('intelligence', { action: 'report', target: app.target });
            if (discovery?.target !== app.target || currentApp()?.target !== app.target)
              throw Error('Windows target changed. Select the folder again.');
          }
          const result = folder
            ? await (await import('./uft.js')).readUft(files, csv, parseAliases(aliases), bindings, review, discovery, exitReview)
            : /\.json$/i.test(file.name)
            ? { cases: await tools.restoreQueue(file, confirmUnsignedWorkflow), warnings: [] }
            : await tools.readCases(file);
          const existingReviews = new Set(cases.map(item => item.uftImportId).filter(Boolean));
          if (result.cases.some(item => existingReviews.has(item.uftImportId)))
            throw Error('This queue includes a reviewed selection already open. Open it in a separate queue.');
          if (cases.length + result.cases.length > 1000)
            throw Error('Save this queue and start another. The limit is 1,000 cases.');
          await tools.redactBlockedReviews(result.cases);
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
      await refreshControls();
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
        tools.batchText(base(), [...batch, item], prior());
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
    const hiddenBefore = new Set(cases.filter(withheld));
    if ((refreshCatalog && currentApp()?.kind === 'windows') || needsEvidence(currentApp())) {
      const before = revision;
      const id = currentApp().target;
      const hasTabs = (!startNew && tools.hasTabCheck(existing(), builderMode?.())) ||
        items.some((item) => item.status === 'Ready' && tools.hasTabCheck(item.script));
      checking = true;
      if (refreshCatalog) await refresh(hasTabs);
      await refreshControls();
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
    tools.classify(cases, currentApp(), controlEvidence);
    const changed = (item) => item.status !== previous.get(item);
    // Added rows retain their status even when discovery revokes access.
    if (!cases.some(item => changed(item) || hiddenBefore.has(item) !== withheld(item))) return false;
    render();
    // Only changes within the requested batch should interrupt an apply.
    if (!items.some(changed)) return false;
    notice.textContent = 'Case readiness changed. Review the updated cases before continuing.';
    return true;
  }
  $('planBatches').onclick = async () => {
    if (await readinessChanged()) return;
    const plans = tools.batchPlans(base(), cases, prior());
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
    const data = JSON.stringify(tools.planManifest(base(), cases, prior()), null, 2);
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
      const before = revision;
      const commit = await tools.prepareStaging(cases, batch, true);
      if (revision !== before || !dialog.open || busy) return;
      const { text, migration } = tools.migrationBatch(base(), batch, prior());
      if (migration.length) apply(text, startNew, currentApp(), migration);
      else apply(text, startNew, currentApp());
      commit();
      dialog.close();
    } catch (error) {
      notice.textContent = error.message;
    }
  };
  $('saveMigration').onclick = async () => {
    if (checking || busy) return;
    if (cases.some(item => item.uftImportId)) {
      const before = revision;
      checking = true;
      await refreshControls();
      checking = false;
      const interrupted = revision !== before || busy || !dialog.open;
      render();
      if (interrupted) return;
      if (cases.some(preventsSave)) {
        notice.textContent = 'Cannot save until all reviewed controls are verified. Check discovery and reopen Migration.';
        return;
      }
    }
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
    $('exitConfirm').checked = false;
    for (const field of ['exitProfile','exitLabel','exitId']) $(field).value = '';
    $('uftData').value = '';
    $('uftReviewControls').checked = false;
    $('uftBindings').value = '';
    evidenceRequest++;
    controlEvidence.clear();
    cases.length = 0;
    search.value = filter.value = notice.textContent = '';
    render();
  };
}
