const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const requirementList = (requirements = []) =>
  requirements.length
    ? `<ul class="knowledge-requirements">${requirements
        .map(
          (item) =>
            `<li class="${item.checks?.length ? 'covered' : 'uncovered'}"><strong>${escape(item.requirement)}</strong><small>${
              item.checks?.length
                ? escape(item.checks.map((check) => check.title).join(' · '))
                : 'No linked check'
            }</small></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">No requirements were supplied with this learning draft.</p>';

export function mountKnowledge({ setup, review, delivery, api, values, showError, reviewedMigration, migrationDetails, restoreMigration }) {
  const setupSlot = document.querySelector('#knowledgeSetup');
  const reviewSlot = document.querySelector('#knowledgeReview');
  const deliverySlot = document.querySelector('#knowledgeDelivery');
  let enabled = false;
  let pages = '1';
  let latest;
  let approved;
  let retained;
  let target = '';
  let statusText = '';

  const targetNow = () => values().target;
  const clear = ({ preserveChoice = true } = {}) => {
    latest = undefined;
    approved = undefined;
    retained = undefined;
    statusText = '';
    if (!preserveChoice) enabled = false;
  };
  const plan = () => review.querySelector('#script')?.value || '';
  const matchingApproval = () => approved && latest?.script === plan();

  review.querySelector('#script').addEventListener('input', () => {
    if (latest && approved && !matchingApproval()) {
      approved = undefined;
      render();
    }
  });
  function render() {
    if (!setupSlot || !reviewSlot || !deliverySlot) return;
    setupSlot.innerHTML = `<details class="knowledge-card" ${enabled ? 'open' : ''}><summary>System learning <small>Optional, local and reviewable</small></summary><p>When enabled, Draft checks learns a versioned local draft from your selected source. It never sends an extra request to a remote model.</p><label><input type="checkbox" name="knowledgeEnabled" ${enabled ? 'checked' : ''} /> Learn this system for this draft</label><label>Pages to inspect <select name="knowledgePages"><option value="1" ${pages === '1' ? 'selected' : ''}>One page</option><option value="2" ${pages === '2' ? 'selected' : ''}>Up to two pages</option><option value="3" ${pages === '3' ? 'selected' : ''}>Up to three pages</option></select></label><small>Exploration reads approved pages without clicking. Documentation learning uses the text in this form.</small><p data-knowledge-status>${escape(statusText)}</p></details>`;
    const pending = latest && !matchingApproval();
    reviewSlot.innerHTML = latest
      ? `<aside class="knowledge-card"><b>LEARNING DRAFT</b><h3>${matchingApproval() ? 'Approved reviewed plan' : 'Review changes before use'}</h3>${migrationDetails(matchingApproval() ? approved : latest)}<p>${latest.changes?.added?.length || 0} proposed additions · ${latest.changes?.removed?.length || 0} removed observations</p><details><summary>Requirements and linked checks</summary>${requirementList((matchingApproval() ? approved : latest).requirements)}</details><details><summary>Show proposed changes</summary><pre>+ ${escape(latest.changes?.added?.join('\n+ ') || 'None')}\n- ${escape(latest.changes?.removed?.join('\n- ') || 'None')}</pre></details>${pending ? '<button type="button" class="light" data-approve-knowledge>Approve this reviewed plan</button><small>Approval is required again after editing the scenario text.</small>' : '<p class="knowledge-confirmed">✓ This exact plan is approved for the selected learning version.</p>'}</aside>`
      : retained
        ? `<aside class="knowledge-card"><b>RETAINED LEARNING</b><h3>Previously approved version</h3>${migrationDetails(approved)}<p>Approved ${escape(new Date(retained.approvedAt).toLocaleString())}. Load it only when it still matches the intended test.</p><button type="button" class="light" data-load-approved>Load approved plan for review</button></aside>`
        : '';
    deliverySlot.innerHTML = matchingApproval()
      ? `<aside class="knowledge-receipt"><strong>Approved local learning retained</strong><br><small>Version ${escape(approved.version.slice(0, 12))} · plan and source digests recorded with this campaign.</small><details><summary>Requirement coverage</summary>${requirementList(approved.requirements)}</details></aside>`
      : '';
    const enabledInput = setupSlot.querySelector('[name=knowledgeEnabled]');
    enabledInput.addEventListener('change', () => {
      enabled = enabledInput.checked;
      if (!enabled) clear({ preserveChoice: false });
      render();
    });
    setupSlot.querySelector('[name=knowledgePages]').addEventListener('change', (event) => {
      pages = event.target.value;
    });
    reviewSlot
      .querySelector('[data-approve-knowledge]')
      ?.addEventListener('click', () => approveDraft().catch(showError));
    reviewSlot.querySelector('[data-load-approved]')?.addEventListener('click', loadApproved);
  }

  async function refresh(nextTarget = targetNow()) {
    if (!nextTarget || nextTarget === target) return;
    target = nextTarget;
    clear();
    render();
    try {
      const journal = await api(`knowledge/get?target=${encodeURIComponent(target)}`);
      if (target !== nextTarget) return;
      approved = journal.approved;
      retained = journal.versions?.find((version) => version.id === journal.approved?.version);
      render();
    } catch (error) {
      statusText = `Previous learning could not be loaded: ${error.message}`;
      render();
    }
  }

  async function draft(input, migration) {
    if (!enabled) return null;
    const requestedTarget = input.target;
    if (target !== requestedTarget) await refresh(requestedTarget);
    statusText = 'Learning a local draft…';
    render();
    const learned = await api('knowledge/learn', { ...input, migration, maxPages: Number(pages) });
    if (requestedTarget !== targetNow())
      throw Error('The application changed while learning. Draft the plan again.');
    target = requestedTarget;
    latest = learned.version;
    approved = undefined;
    retained = learned.approved ? retained : undefined;
    statusText =
      'Learning draft ready. Review the scenario text and approve it if you want to retain the evidence.';
    render();
    return latest.script;
  }

  async function approveDraft() {
    const reviewedPlan = plan();
    if (!latest || !reviewedPlan) throw Error('Draft and review a scenario before approving learning.');
    const receipt = await api('knowledge/approve', {
      ...values(),
      target: targetNow(),
      version: latest.id,
      plan: reviewedPlan,
      migration: reviewedMigration(reviewedPlan),
    });
    if (plan() !== reviewedPlan) throw Error('Plan changed during approval. Review the new text.');
    latest = { ...latest, script: reviewedPlan };
    approved = receipt.approved;
    retained = undefined;
    statusText = 'Approved. This exact reviewed plan will be retained with the campaign.';
    render();
  }

  function loadApproved() {
    if (!retained?.script || target !== targetNow()) return;
    const script = review.querySelector('#script');
    if (!script) return;
    latest = { ...retained, script: retained.approvedScript || retained.script };
    script.value = latest.script;
    restoreMigration(approved?.migration);
    approved = { ...approved, requirements: approved?.requirements || retained.requirements };
    statusText = 'Loaded the retained plan. Review it before choosing delivery.';
    render();
  }

  setup.addEventListener('change', (event) => {
    if (event.target?.name === 'target') void refresh(event.target.value);
  });
  new MutationObserver(() => {
    const nextTarget = targetNow();
    if (nextTarget && nextTarget !== target) void refresh(nextTarget);
  }).observe(setup.querySelector('[name=target]'), { childList: true, subtree: true });
  render();
  void refresh(targetNow());
  return {
    reset() {
      clear({ preserveChoice: false });
      target = '';
      render();
      void refresh(targetNow());
    },
    preview(nextPlan) {
      if (latest && nextPlan !== latest.script) approved = undefined;
      render();
    },
    draft,
    payload() {
      return matchingApproval() ? { knowledge: approved } : {};
    },
    render,
  };
}
