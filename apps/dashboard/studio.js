import { mountPairing, observeRunnerResponse } from './pairing.js';
import { askOperator, discussion } from './clarification.js';
import { workflowPicker, evidenceList } from './research-ui.js';
import { apiBase, preferences } from './scope.js';
import { exitMigration, hasExitStep } from '../runner/step-syntax.mjs';
import { mountMigration } from './migration.js';
import { navigate } from './navigation.js';
import { mountAdvisor } from './advisor.js';
import { latestTests } from './gaps.js';
import { expand } from './library.js';
import { renderTestOptions, readTestOptions } from './breadth.js';
import { mountKnowledge } from './knowledge.js';
import { roundTrail, roundSummary, triage, actionPayload, gateInputs, decision, deployment, retestFields, showCoverage } from './decision.js';
const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const date = (value) => new Date(value).toLocaleString();
const labels = {
  waiting: 'Awaiting fix',
  exhausted: 'Limit reached',
  testing: 'Testing…',
  reporting: 'Reporting…',
  auth_required: 'Sign-in required',
};
const badge = (status) => `<span class="badge ${esc(status)}">${esc(labels[status] || status)}</span>`;
const list = (rows, empty) =>
  rows.length ? `<div class="list">${rows.join('')}</div>` : `<div class="empty">${empty}</div>`;
function videoOptions(prefix) {
  const mode=$('#'+prefix+'Video').value;
  const match=$('#'+prefix+'VideoMatch').value.trim();
  if(mode==='matching' && !match) throw Error('Enter an error code or message to keep.');
  return mode==='off'?undefined:{mode,match};
}
function videoReceipt(video) {
  if(!video)return '';
  return 'Runner video · '+video.state+(video.path?' · '+video.path:'')+
    (video.missed?' · '+video.missed+' missed captures':'')+(video.limited?' · recording limit reached':'');
}
for(const prefix of ['desktop','campaign']){
  const select=$('#'+prefix+'Video');
  const update=()=>{$('#'+prefix+'VideoMatch').parentElement.hidden=select.value!=='matching'};
  select.onchange=update;
  select.form?.addEventListener('reset',()=>queueMicrotask(update));
}
const setup = $('#setup');
const delivery = $('#delivery');
const fields = setup.elements;
const routing = delivery.elements;
const values = () => ({
  ...Object.fromEntries(
    [...new FormData(setup)].filter(([k]) => !k.startsWith('test-') && !k.startsWith('knowledge')),
  ),
  ...(fields.kind.value === 'web' ? { testOptions: readTestOptions($('#testOptions')) } : {}),
  profiles: [...new FormData(setup).getAll('profiles')],
  docs: fields.source.value === 'docs' ? fields.docs.value : '',
});
const knowledge = mountKnowledge({
  setup, review: $('#review'), delivery, api, values, showError, reviewedMigration, migrationDetails,
  restoreMigration(entries) {
    migration = entries;
    prepareReview();
    autosave();
  },
});
function resetExtras(item) {
  renderTestOptions($('#testOptions'), item?.testOptions || {});
  knowledge.reset(item);
  $('#buildDetails').open = false;
  if (item?.release) {
    routing.environment.value = item.release.environment || '';
    routing.maxFailures.value = item.release.gates?.maxFailures || 0;
    routing.maxSeconds.value = item.release.gates?.maxDurationMs / 1000 || '';
    $('#buildDetails').open = Boolean(routing.environment.value);
  }
}
resetExtras();
let studio;
let timer;
let version = 0;
let recording;
let recordingProfile;
let recordingTimer, questionController;
const authStatus = new Map();

function challengeInstruction(challenge = {}) {
  if (challenge.target === 'app:staff-demo' && challenge.profile === 'operator')
    return 'Operator demo on the local runner. Choose “Approve demo sign-in” in the browser window. No real notification was sent.';
  const kind = challenge.promptKind || challenge.challenge || 'unknown';
  const action =
    kind === 'push'
      ? 'Approve the sign-in notification in your authenticator.'
      : kind === 'key'
        ? 'Use the security key in the runner browser.'
        : kind === 'code'
          ? 'Enter the code only in the runner browser.'
          : 'Complete the provider’s requested second factor in the runner browser.';
  return `${challenge.profile || 'Test identity'} on ${challenge.label || challenge.target || 'the approved application'} requires 2FA. ${action} QA Buddy never accepts codes, push approvals, recovery codes, or security-key responses.`;
}

async function api(path, body) {
  const response = await fetch(
    `${apiBase}/${path}`,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : path === 'studio' ? { cache: 'no-store' } : {},
  );
  if (response.status === 401 && !$('#signOut').hidden) {
    const account = await fetch('/api/account').then((response) => response.json());
    if (!account.signedIn) location.reload();
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  if (studio) observeRunnerResponse(appCatalog(), path, body, result);
  return result;
}

function showError(error) {
  $('#error').hidden = false;
  $('#error').textContent = error.message;
  $('#error').scrollIntoView();
}

const trackerName = (name) => (name === 'ADO' ? 'Azure DevOps (ADO)' : name);
const option = (value, label, enabled = true) =>
  `<option value="${esc(value)}" ${enabled ? '' : 'disabled'}>${esc(label)}${enabled ? '' : ' · setup needed'}</option>`;

function configure() {
  for (const node of document.querySelectorAll('.visionDestination'))
    node.textContent = studio.vision
      ? 'Vision destinations · ' + (studio.visionRoutes||studio.vision)
      : 'Optional · configure PACK_VISION_MODEL on the API server for direct image input.';
  $('#runTask').disabled = $('#exploreGoal').disabled = $('#visionAsk').disabled = $('#routeVision').disabled = !studio.vision;

  configureTargets();
  fields.agent.innerHTML = studio.providers
    .map(({ name, model, enabled }) => option(name, model ? `${name} · ${model}` : name, enabled))
    .join('');
  routing.output.innerHTML = Object.entries(studio.routes)
    .map(([name, destination]) =>
      option(name, destination ? `${trackerName(name)} · ${destination}` : trackerName(name), !!destination),
    )
    .join('');
  routing.fixture.querySelector('[value=managed]').disabled = !studio.fixtureReady;
  routing.repair.disabled = !studio.repairReady;
  $('#repairHint').textContent = studio.repairReady
    ? 'Requests a fix after each failure with rounds remaining.'
    : 'Set PACK_REPAIR_URL and PACK_REPAIR_TOKEN to connect a repair service.';
  $('#callback').textContent = studio.callbackReady
    ? 'Resume manually or signal readiness from CI with the callback.'
    : 'Resume manually after deployment. Set PACK_CALLBACK_TOKEN for CI callbacks.';
  controls();
}

function appCatalog() {
  const known = studio.apps || [];
  return known.length
    ? known
    : studio.targets.map((target) => ({
        target,
        label: target,
        kind: 'web',
        runner: 'Local Chromium',
        templates: [],
        remote: false,
      }));
}

function profilesFor(target) {
  const app = appCatalog().find((candidate) => candidate.target === target);
  return app?.profiles || [];
}
function profileLabel(profile) {
  return `${profile.label || profile.id} · ${profile.method || 'saved session'}${profile.mfa ? ' · 2FA' : ''}`;
}
function campaignProfileControls({ clear = false } = {}) {
  const target = fields.target.value;
  const profiles = profilesFor(target);
  const selected = clear ? new Set() : new Set([...new FormData(setup).getAll('profiles')]);
  $('#campaignProfiles').innerHTML = profiles.length
    ? profiles
        .map(
          (profile) =>
            `<label class="profile-choice ${profile.mfa ? 'requires-mfa' : ''}"><input type="checkbox" name="profiles" value="${esc(profile.id)}" ${selected.has(profile.id) ? 'checked' : ''}/><span><strong>${esc(profile.label || profile.id)}${profile.mfa ? ' · 2FA required' : ''}</strong><small>ID ${esc(profile.id)} · ${esc(profile.method || 'runner profile')}${profile.mfa ? ' · needs a person on the runner' : ''}</small></span></label>`,
        )
        .join('')
    : '<p class="muted">No protected identities are approved for this application. This campaign will use a guest session.</p>';
  $('#campaignAuth').hidden = !profiles.length;
}

function desktopProfileControls(target) {
  const profiles = profilesFor(target);
  const desktop = $('#desktopProfile');
  const previous = desktop.value;
  desktop.innerHTML =
    '<option value="">Guest session</option>' +
    profiles.map((profile) => option(profile.id, profileLabel(profile))).join('');
  if (profiles.some((profile) => profile.id === previous)) desktop.value = previous;
  $('#desktopProfileLabel').hidden = !profiles.length;
  $('#desktopProfileHint').hidden = !profiles.length;
  const active = profiles.find((profile) => profile.id === desktop.value);
  $('#desktopProfileHint').textContent = active?.mfa
    ? '2FA required. Verify this identity in Connections before opening a session. Replay pauses for verification.'
    : active?.id === 'windows-sso'
      ? 'Arm the optional QA Buddy extension before opening. Complete sign-in on the Windows runner, then focus the native app.'
      : 'Choose a protected profile only when the target needs a sign-in.';
}

function selectedProfiles() {
  return profilesFor(fields.target.value).filter((profile) =>
    [...new FormData(setup).getAll('profiles')].includes(profile.id),
  );
}

function mfaProfilesForItem(item) {
  const current = new Set(item.profiles || []);
  return profilesFor(item.target)
    .filter((profile) => current.has(profile.id) && profile.mfa)
    .map((profile) => profile.id);
}

function renderProfileSummary() {
  const profiles = selectedProfiles();
  const mfa = profiles.filter((profile) => profile.mfa);
  const message = profiles.length
    ? `Testing as ${profiles.map((profile) => profile.label || profile.id).join(', ')}. Credentials remain on the runner.`
    : 'Testing as Guest. No protected identity is attached.';
  for (const element of [$('#reviewAuth'), $('#deliveryAuth')]) {
    element.hidden = false;
    element.textContent =
      message +
      (mfa.length
        ? ` 2FA is required for ${mfa.map((profile) => profile.label || profile.id).join(', ')}. The run will pause for a person.`
        : '');
  }
}

function configureTargets() {
  const current = fields.target.value;
  const catalog = appCatalog();
  const kinds = [...new Set(catalog.map((app) => app.kind))];
  const previousKind = fields.kind.value;
  fields.kind.innerHTML = kinds
    .map((kind) =>
      option(
        kind,
        kind === 'web'
          ? 'Web application'
          : kind === 'macos'
            ? 'macOS application'
            : kind === 'windows'
              ? 'Windows application'
              : 'Electron application',
      ),
    )
    .join('');
  if (kinds.includes(previousKind)) fields.kind.value = previousKind;
  const options = catalog.filter((app) => app.kind === fields.kind.value);
  fields.target.innerHTML = options.map((app) => option(app.target, `${app.label} · ${app.runner}`)).join('');
  if (options.some((app) => app.target === current)) fields.target.value = current;
  campaignProfileControls();
  desktopOptions();
}

function syncExecution() {
  const kind = fields.kind.value;
  const mfa = selectedProfiles().filter((profile) => profile.mfa);
  const unattended = fields.execution.querySelector('option[value="unattended"]');
  unattended.disabled = Boolean(mfa.length);
  if (mfa.length && fields.execution.value === 'unattended') fields.execution.value = 'visible';
  $('#mfaSetupNotice').hidden = !mfa.length;
  $('#mfaSetupNotice').textContent = mfa.length
    ? `2FA required for ${mfa.map((profile) => profile.label || profile.id).join(', ')}. Verify the profile in Connections before exploring or recording. Each campaign round pauses for verification on the runner.`
    : '';

  $('#executionHint').textContent = mfa.length
    ? 'Visible runner required. Finish 2FA in the browser opened on the runner, then resume the campaign.'
    : kind === 'web'
      ? 'Web checks can run unattended, visible, or step-by-step.'
      : fields.execution.value === 'supervised'
        ? 'Each action pauses for your approval in the campaign journal.'
        : 'Native apps require an unlocked interactive runner. Choose supervised for sensitive flows.';
}

function desktopOptions() {
  const surface = document.querySelector('[name=surface]:checked')?.value || 'web';
  const apps = appCatalog().filter((app) => app.kind === surface);
  const select = $('#desktopPath');
  const old = select.value;
  select.innerHTML = apps.length
    ? apps
        .map((app) => option(app.target, `${app.label} · ${app.runner}${app.remote ? ' · remote' : ''}`))
        .join('')
    : '<option value="">No approved runner for this surface</option>';
  if (apps.some((app) => app.target === old)) select.value = old;
  const selected = apps.find((a) => a.target === select.value);
  $('#desktopPathHint').textContent = selected
    ? (selected.remote ? 'Remote session on ' + selected.runner : 'Local session') +
      (selected.templates.length ? ' · Templates: ' + selected.templates.join(', ') : '')
    : 'Add a remote runner in Connections or configure a local application. See Guide for setup instructions.';
  $('[data-desktop-action="launch"]').disabled = !selected || !!recording;
  document
    .querySelectorAll('#desktopRecorder button, #desktopAction')
    .forEach((el) => (el.disabled = !recording));
  if (!recording) $('#runnerState').textContent = selected ? (selected.remote ? 'Remote · configured' : 'Ready to open') : 'Setup required';
  desktopProfileControls(selected?.target);
  const profile = profilesFor(selected?.target).find((item) => item.id === $('#desktopProfile').value);
  $('#learnOptions').hidden = !selected || !!profile;
  if ($('#learnOptions').hidden) $('#learnPath').checked = false;
  $('[data-desktop-action="launch"]').title = profile?.mfa
    ? 'A person must complete 2FA in the runner window.'
    : '';
}

function controls() {
  $('#testOptions').hidden = fields.kind.value !== 'web';
  $('#knowledgeSetup').hidden = fields.source.value === 'record';
  $('#document').hidden = fields.source.value !== 'docs';
  $('#privacy').textContent =
    fields.agent.value === 'Local'
      ? 'Built-in rules. No model or API key required.'
      : `Drafting sends ${fields.source.value === 'docs' ? 'your requirements' : 'the page accessibility snapshot'} to ${fields.agent.value}.`;
  if (fields.source.value === 'record')
    $('#privacy').textContent =
      'Recording actions run immediately. Review the resulting plan before replaying it.';
  $('#options').hidden = !routing.loop.checked;
  routing.limit.disabled = !routing.loop.checked;
  syncExecution();
}

function desktopControl(control) {
  const name = esc(control.name || 'Unnamed control');
  const role = esc(control.role || 'control');
  if (control.controlType && control.enabled !== undefined && 'selector' in control) {
    const selector = control.selector;
    const action = role === 'text' ? 'see' : role === 'input' ? 'fill' : 'click';
    const key = action === 'see' ? control.name : selector;
    const disabled = !key || /[|{}\r\n]/.test(key) || !control.enabled;
    const state = !control.enabled ? 'Disabled' : !key ? 'Needs review' : control.controlType;
    return `<button class="control" ${disabled ? 'disabled' : `data-record-step="${action} ${esc(key)}"`}><span>${name}</span><small>${esc(state)} ${esc(control.automationId)}</small></button>`;
  }
  const action = role === 'input' ? 'fill' : role === 'text' ? 'see' : 'click';
  return `<button class="control" data-record-step="${action} ${name}" title="${action} ${name}"><span>${name}</span><small>${role}</small></button>`;
}

function clearRecording() {
  questionController?.abort();
  clearTimeout(recordingTimer);
  recording = undefined;
  recordingProfile = undefined;
  $('#desktopPreview')?.remove();
  $('#routePanel').hidden = true;
  $('#routeVision').checked = false;
  $('#routeHistory').replaceChildren();
  $('#taskFindings').textContent = '';
  $('#routeSources').replaceChildren();
  $('#workflowName').value = '';
  $('#savedWorkflow').replaceChildren();
  $('#taskData').value = $('#taskDestination').value = $('#taskExpected').value = '';
  $('#taskRejection').checked = $('#taskSandbox').checked = false;
  $('#taskDiscussion').replaceChildren();
  $('#taskReport').hidden = $('#taskFindings').hidden = true;
  $('#taskReport').onclick = null;
  $('#routeLabels').value = $('#routeGoal').value = $('#routeStatus').textContent = '';
  $('#visionPanel').hidden = true;
  $('#visionQuestion').value = '';
  $('#learnPath').checked = false;
  $('#learnPath').disabled = $('#desktopProfile').disabled = false;
  $('#desktopControls').textContent = 'No active session.';
  $('[data-desktop-action="windows"]').hidden = true;
  $('#windowsChoices').replaceChildren();
  $('#windowsChoices').hidden = true;
  $('#windowsLookup').hidden = true;
  $('#windowsLookup').open = false;
  $('#windowsSelector').value = $('#windowsDetail').textContent = '';
  $('#desktopSession .muted').textContent = 'Inspect the application before acting.';
  $('#desktopSteps').value = '';
  $('#desktopAction').value = '';
  $('#recordState').textContent = 'Off';
  $('#runnerState').classList.remove('online');
  document.querySelectorAll('[name=surface],#desktopPath').forEach((el) => (el.disabled = false));
  desktopOptions();
}
function abandon() {
  if (!recording) return;
  fetch(apiBase+'/record/stop', {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: recording.id }),
  }).catch(() => {});
  clearRecording();
}
window.addEventListener('pagehide', abandon);
function armRecordingTimer() {
  clearTimeout(recordingTimer);
  recordingTimer = setTimeout(() => {
    clearRecording();
    showError(Error('Recording expired. Open a new session.'));
  }, 300000);
}
function renderRecording(state) {
  armRecordingTimer();
  document.querySelectorAll('#desktopRecorder button, #desktopAction').forEach((el) => (el.disabled = false));
  if (!state) return;
  recording = state.id ? state : recording;
  $('[data-desktop-action="windows"]').hidden = !state.id || !(state.paused || ['uia2', 'uia3'].includes(state.backend));
  $('#windowsChoices').hidden = !state.choices?.length;
  $('#windowsChoices').replaceChildren(...(state.choices || []).map(({ number, active }) => {
    const button = document.createElement('button');
    button.className = 'light';
    button.dataset.desktopAction = 'selectWindow';
    button.dataset.choice = String(number);
    button.textContent = 'Window ' + number + (active ? ' · in front' : '');
    return button;
  }));
  $('#windowsLookup').hidden = !state.id || !['uia2', 'uia3'].includes(state.backend) || !!state.paused;
  $('#windowsDetail').textContent = '';
  $('#runnerState').textContent = state.id ? '● Supervised session open' : '○ Runner not started';
  $('#runnerState').classList.toggle('online', Boolean(state.id));
  $('#learnPath').disabled = $('#desktopProfile').disabled = !!state.id;
  $('#routePanel').hidden = !state.learning;
  $('#visionPanel').hidden = !state.previewId;
  $('#visionAnswer').textContent = '';
  $('#visionDraft').hidden = true;
  $('#recordState').textContent = state.learning
    ? state.screens + ' views mapped' + (state.backend ? ' · ' + state.backend : '')
    : state.id
      ? 'Session open'
      : 'Off';
  if (state.videoActive) $('#recordState').textContent+=' · Recording video';
  if (Array.isArray(state.controls))
    $('#desktopControls').innerHTML = state.controls.length
      ? state.controls
          .filter(
            (c, i, all) =>
              c.controlType || all.findIndex((other) => other.name === c.name && other.role === c.role) === i,
          )
          .map(desktopControl)
          .join('')
      : state.readOnly
        ? '<div class="empty">Choose a window to inspect the result, or finish the session.</div>'
      : state.paused
        ? '<div class="empty">Refresh controls after returning to the approved window.</div>'
        : '<div class="empty">No accessible controls found. You can still add an OCR or image assertion.</div>';
  if (Array.isArray(state.steps)) $('#desktopSteps').value = state.steps.join('\n');
  if (state.paused) {
    $('[data-desktop-action="snapshot"]').disabled = !!state.readOnly;
    $('#recordState').textContent = state.readOnly ? 'Paused · Read-only inspection' : state.choices ? 'Paused · Choose a window' : 'Paused · Refresh controls to resume';
    $('#desktopAction').disabled = true;
    $('[data-desktop-action="record"]').disabled = true;
  }
  const timing = state.scanTiming
    ? 'Verified with ' + state.scanTiming.scans + ' control scans in ' + state.scanTiming.scanMs + ' ms. '
    : '';
  $('#desktopSession .muted').textContent =
    timing + (state.partial ? 'Partial coverage. Embedded or custom content needs review. ' : '') + state.text;
  const locked = Boolean(state.id);
  document.querySelectorAll('[name=surface]').forEach((input) => (input.disabled = locked));
  $('#desktopPath').disabled = locked;
  document.querySelector('[data-desktop-action="launch"]').disabled = locked;
  const image =
    state.image && (state.image.startsWith?.('data:') ? state.image : `data:image/png;base64,${state.image}`);
  let preview = $('#desktopPreview');
  if (!image) preview?.remove();
  if (image) {
    if (!preview) {
      preview = document.createElement('img');
      preview.id = 'desktopPreview';
      preview.alt = 'Current supervised application window';
      $('#desktopSession').append(preview);
    }
    preview.src = image;
  }
}

async function startDesktop() {
  const target = $('#desktopPath').value;
  if (!target) throw new Error('Choose an approved application first.');
  const app = appCatalog().find((candidate) => candidate.target === target);
  if (!app) throw new Error('That application is no longer approved for this runner.');
  fields.kind.value = app.kind;
  configureTargets();
  fields.target.value = target;
  const profile = $('#desktopProfile').value;
  const learnPath = !$('#learnOptions').hidden && $('#learnPath').checked;
  const input = { target, video:videoOptions('desktop'), learnPath, sandbox: learnPath, profiles: profile ? [profile] : [] };
  const waiting = app.kind === 'windows' && profile;
  if (waiting) $('#runnerState').textContent = 'Waiting for sign-in · Complete any browser prompt and return to the native window.';
  let state;
  try {
    state = app.kind === 'windows' && !profile
      ? await (await import('./intelligence.js')).openWindows(api, 'record/start', input, $('#desktopPath').closest('article'))
      : await api('record/start', input);
  } finally {
    if (waiting) $('#runnerState').textContent = 'Ready to open';
  }
  if (location.hash !== '#desktop') {
    await api('record/stop', { id: state.id });
    return;
  }
  recordingProfile = profile || undefined;
  const name = fields.namedItem('name');
  if (!name.value.trim() || name.value === name.defaultValue || name.value === name.dataset.recordedName) {
    name.value = name.dataset.recordedName = (app.label.trim() || app.target).slice(0, 80);
  }
  renderRecording(state);
  if (state.learning) await workflowPicker(api,target);
}

$('#windowsSelector').oninput = () => { $('#windowsDetail').textContent = ''; };

async function recordDesktopStep(step) {
  if (!recording?.id) throw new Error('Open a supervised session first.');
  const state = await api('record/step', { id: recording.id, step });
  if (recording?.id === state.id) renderRecording(state);
}

async function finishDesktop() {
  if (!recording?.id) throw new Error('Open a supervised session first.');
  const profile = recordingProfile;
  const plan = await api('record/stop', { id: recording.id, publish: recording.learning });
  clearRecording();
  if (plan.preview) {
    const { reviewWindows } = await import('./intelligence.js');
    plan.published = (await reviewWindows(api, plan.target, plan.preview)).confirm;
  }
  delivery.reset();

  resetExtras();
  migration = undefined;
  $('#recordState').textContent = 'Ready to review';
  fields.source.value = 'record';
  fields.agent.value = 'Local';
  fields.execution.value = 'supervised';
  campaignProfileControls({ clear: true });
  if (profile) {
    const checkbox = setup.querySelector(`input[name="profiles"][value="${CSS.escape(profile)}"]`);
    if (checkbox) checkbox.checked = true;
  }
  controls();
  $('#script').value = plan.script;
  prepareReview();
  autosave();
  if (plan.published) {
    $('#learnReceipt').hidden = false;
    $('#learnReceipt').textContent =
      'Session map saved to Knowledge. Add an independent expectation before running.';
    $('#intelTarget').dataset.requested = plan.target;
  }
  $('#videoReceipt').hidden=!plan.video;
  $('#videoReceipt').textContent=videoReceipt(plan.video);
  $('#evidence').textContent = plan.evidence || 'Guided desktop session';
  location.hash = 'builder';
  step(1);
}

function step(index) {
  scheduleAdvisor();
  $('#reopen').disabled = !['web', 'electron'].includes(fields.kind.value);
  if (index > 0) renderProfileSummary();
  if (index === 1) void loadWorkflows();
  $('#error').hidden = true;
  document.querySelectorAll('#builder form').forEach((form, position) => (form.hidden = index !== position));
  document
    .querySelectorAll('.steps span')
    .forEach((span, position) => span.classList.toggle('active', position === index));
  window.scrollTo(0, 0);
  $('#builder form:not([hidden]) :is(input,textarea,select)').focus({
    preventScroll: true,
  });
}

const guide = $('#guide');
let intro = true;
try {
  intro = preferences.getItem('jca:intro') !== 'done';
} catch {}
function setIntro(show) {
  intro = show;
  $('#welcome').hidden = !show;
  try {
    preferences.setItem('jca:intro', show ? 'show' : 'done');
  } catch {}
}
$('#dismiss').onclick = () => {
  setIntro(false);
  render();
};
$('#replay').onclick = () => {
  guide.close();
  setIntro(true);
  location.hash = 'workspace';
  $('#welcome').scrollIntoView({ block: 'center' });
};
function workspace(summary) {
  const items = studio.campaigns;
  $('#welcome').hidden = !intro;
  $('#campaigns').hidden = !items.length && intro;
  $('#journalTools').previousElementSibling.hidden = !items.length && intro;
  $('#journalTools').hidden = !items.length;
  $('#stats').innerHTML = [
    [summary.runs, 'Total runs'],
    [summary.tests, 'Checks run'],
    [items.filter((item) => item.status === 'waiting').length, 'Awaiting fix'],
  ]
    .map(([count, label]) => `<div><strong>${count}</strong>${label}</div>`)
    .join('');
  journal();
}
$('#journalQuery').oninput = journal;
$('#journalFilter').onchange = journal;
function journal() {
  const filter = $('#journalFilter').value;
  const query = $('#journalQuery').value.trim().toLowerCase();
  const items = studio.campaigns.filter((item) => {
    const matches =
      filter === 'attention'
        ? ['auth_required', 'waiting', 'error', 'exhausted', 'failed'].includes(item.status)
        : filter === 'ready'
          ? item.results.at(-1)?.release?.underlying === 'ready' && item.results.at(-1)?.round === item.round
          : !filter || item.status === filter;
    return (
      matches &&
      [item.name, item.target, item.release?.environment, item.release?.build, item.release?.commit]
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  });
  $('#journalCount').textContent = items.length + ' of ' + studio.campaigns.length;
  $('#campaigns').innerHTML = list(
    items.map((item) => {
      const mfa = item.mfaProfiles?.length ? item.mfaProfiles : mfaProfilesForItem(item);
      return `<a class="entry ${mfa.length || item.mfaPending?.length ? 'requires-mfa' : ''}" href="#detail/${item.id}"><div class="grow">${esc(item.name)}<small>${esc(item.target)} · ${item.mode} · ${esc(item.agent)}${item.release?.build ? ' · ' + esc(item.release.environment) + ' / ' + esc(item.release.build) : ''}${mfa.length ? ' · 2FA required' : ''}</small></div>${roundTrail(item)} ${badge(item.status)} →</a>`;
    }),
    studio.campaigns.length
      ? 'No campaigns match these filters.'
      : '<b>START HERE</b><h2>Try the coffee storefront</h2><p>Explore the included demo and review its cart checks before testing.</p><button class="light" data-new>Draft my first plan →</button>',
  );
}

let connectionPane;
const manager = () => studio.member?.role === 'manager' && studio.member.admin !== false;

async function showConnectionPane(requested) {
  const allowed = manager() ? ['components', 'pairing', 'maintenance'] : ['components'];
  const pane = allowed.includes(requested) ? requested : 'applications';
  for (const link of document.querySelectorAll('.connection-tabs a')) {
    const id = link.dataset.pane;
    link.hidden = id !== 'applications' && !allowed.includes(id);
    if (id === pane) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    $('#' + id).hidden = id !== pane;
  }
  if (connectionPane === pane) return;
  connectionPane = pane;
  if (pane === 'applications') return;
  const host = $('#' + pane);
  // Keep late asynchronous work on the old subtree when navigating away.
  const root = document.createElement('div');
  host.replaceChildren(root);
  root.textContent = 'Loading…';
  try {
    const shared = { api, esc };
    if (pane === 'components') {
      const { mountComponents } = await import('./components.js');
      await mountComponents(root, { ...shared, manager: manager() }).render();
    } else if (pane === 'pairing') {
      await mountPairing(root, { ...shared, appCatalog, refresh: async () => {
        await render();
        configureTargets();
        controls();
      } }).render();
    } else {
      const { mountMaintenance } = await import('./maintenance.js');
      await mountMaintenance(root, shared);
    }
  } catch (error) {
    root.textContent = error.message;
  }
}

let setupMounted = false;
async function setupWizard() {
  if (!manager() || setupMounted) return;
  setupMounted = true;
  const root = $('#setupWizard');
  root.hidden = false;
  try {
    const { mountSetup } = await import('./setup-wizard.js');
    await mountSetup(root, { api, esc, startDemo: () => openBuilder() }).refresh();
  } catch (error) {
    root.textContent = 'Setup unavailable. ' + error.message;
  }
}

function connections() {
  const identity = studio.member?.name ? studio.member.name + ' · ' + studio.member.role : 'Local access';
  $('#management').innerHTML =
    '<h2>Runner activity</h2><p>' +
    esc(identity) +
    ' · ' +
    (studio.parallel ? 'Independent runner sessions' : 'One session at a time') +
    '</p>' +
    list(
      studio.campaigns
        .filter((c) => ['testing', 'reporting'].includes(c.status))
        .map((c) => {
          const runner = appCatalog().find((a) => a.target === c.target)?.runner || 'Local';
          return (
            '<a class="entry" href="#detail/' +
            esc(c.id) +
            '">' +
            esc(runner) +
            ' · ' +
            esc(c.name) +
            ' · ' +
            (studio.decisions?.some((p) => p.campaign === c.id) ? 'Decision needed' : esc(c.status)) +
            ' →</a>'
          );
        }),
      'No active campaigns.',
    );

  const row = (name, detail, enabled) =>
    `<div class="entry"><div class="grow"><strong>${esc(name)}</strong><small>${esc(detail)}</small></div>${enabled ? 'Configured' : 'Setup needed'}</div>`;
  const keys = {
    Local: 'Built-in rules',
    Savant: 'Start npm run ai:gateway',
    Ollama: 'OLLAMA_MODEL',
    OpenAI: 'OPENAI_MODEL + OPENAI_API_KEY',
    Claude: 'ANTHROPIC_MODEL + ANTHROPIC_API_KEY',
    Gemini: 'GEMINI_MODEL + GEMINI_API_KEY',
    Custom: 'PACK_MODEL_URL + PACK_MODEL',
  };
  $('#services').innerHTML =
    '<h2>Test planners</h2>' +
    list(
      studio.providers.map((agent) =>
        row(agent.name, keys[agent.name] + (agent.model ? ` · ${agent.model}` : ''), agent.enabled),
      ),
    ) +
    '<h2>Reporting & repair</h2>' +
    list([
      ...Object.entries(studio.routes).map(([name, destination]) =>
        row(
          trackerName(name),
          destination ||
            (name === 'ADO'
              ? 'PACK_ADO_ORG + PACK_ADO_PROJECT + PACK_ADO_PAT'
              : `See PACK_${name.toUpperCase()}_* in .env.example`),
          destination,
        ),
      ),
      row('Repair webhook', 'PACK_REPAIR_URL + PACK_REPAIR_TOKEN', studio.repairReady),
      row('Ready callback', 'PACK_CALLBACK_TOKEN', studio.callbackReady),
    ]) +
    '<h2>Automation runners</h2>' +
    list(
      appCatalog().map((app) =>
        row(
          app.label,
          `${app.url ? app.url + ' · ' : ''}${app.kind} · ${app.runner}${app.remote ? ' · remote' : ''}`,
          true,
        ),
      ),
      'No approved applications configured yet.',
    ) +
    '<p>Configuration indicates settings only. Connectivity is checked when a session or campaign starts.</p>';
  const catalog = appCatalog().filter((app) => app.canCreateProfile);
  const previous = $('#identityApp').value;
  $('#identityApp').innerHTML = catalog.map((app) => option(app.target, app.label)).join('');
  if (catalog.some((app) => app.target === previous)) $('#identityApp').value = previous;
  $('#createIdentity').hidden = !catalog.length;
  const verifying = [...authStatus.values()].some((status) => status.kind === 'pending');
  const challenge = studio.authChallenge;
  $('#authChallenge').hidden = !challenge;
  $('#authChallenge').textContent = challenge ? challengeInstruction(challenge) : '';
  const profiles = appCatalog().flatMap((app) =>
    (app.profiles || []).map((profile) => ({ ...profile, target: app.target, application: app.label })),
  );
  $('#authProfiles').innerHTML = list(
    profiles.map((profile) => {
      const key = `${profile.target}/${profile.id}`;
      const status = authStatus.get(key);
      const hint =
        profile.id === 'windows-sso' && profile.method === 'existing'
          ? 'Arm the optional browser extension for one test sign-in. Return focus to the native Windows app after verification.'
          : profile.method === 'interactive'
          ? 'Complete the sign-in and any MFA in the runner window.'
          : 'Verification runs on the approved runner.';
      return `<div class="entry auth-entry ${profile.mfa ? 'requires-mfa' : ''}"><div class="grow"><strong>${esc(profile.label || profile.id)}</strong><small>${esc(profile.application)} · ${esc(profile.method || 'runner profile')} · ID ${esc(profile.id)}${profile.mfa ? ' · 2FA required' : ''}</small><small class="auth-hint">${profile.mfa ? 'A person must complete the second factor in the runner window. QA Buddy never requests the code.' : hint}</small><span class="auth-status ${esc(status?.kind || '')}" data-auth-status="${esc(key)}" role="status" aria-live="polite">${esc(status?.message || '')}</span></div><span class="badge">Private</span><button class="light" data-auth="verify" data-target="${esc(profile.target)}" data-profile="${esc(profile.id)}">${profile.mfa ? 'Complete 2FA' : 'Verify sign-in'}</button>${['interactive', 'password'].includes(profile.method) && !profile.mfaLocked ? `<button class="light" data-auth="mfa"  data-target="${esc(profile.target)}" data-profile="${esc(profile.id)}" data-mfa="${profile.mfa ? 'false' : 'true'}">${profile.mfa ? 'Mark as no 2FA' : 'Mark 2FA required'}</button>` : ''}${profile.method === 'interactive' || profile.mfa ? `<button class="light" data-auth="forget" data-target="${esc(profile.target)}" data-profile="${esc(profile.id)}">Forget session</button>` : ''}</div>`;
    }),
    'No authentication profiles are configured for approved applications. Add profiles to the private runner configuration.',
  );
  if (verifying || challenge)
    for (const button of document.querySelectorAll('[data-auth]')) button.disabled = true;
}

function deliveryReceipt(result) {
  const label = esc(result.delivery);
  const url = result.workItem?.url;
  return url?.startsWith('https://dev.azure.com/')
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`
    : label;
}

function decisionPrompt(p) {
  return `<div class="supervise"><div id="decisionForm"><b>HUMAN DECISION · ${esc(p.reason)}</b>
    <strong>${esc(p.step)}</strong><small>${esc(p.lane)} · Scenario ${esc(p.scenario)} · Step ${esc(p.index)}</small>
    ${p.choices ? `<label>Choose an option<select id="decisionChoice"><option value="">Select before continuing</option>${p.choices.map((choice, i) => `<option value="${i}">${esc(choice)}</option>`).join('')}</select></label>` : ''}
    ${p.previous ? `<small>Previous default · ${esc(p.previous)}</small>` : ''}
    <label>Decision note<input id="decisionNote" maxlength="400" placeholder="Reason or exception · no credentials" /></label>
    ${p.reusable ? '<label><input type="checkbox" id="rememberChoice" /> Make this the default after a passing scenario. A reason is required.</label>' : ''}
    <small>Otherwise this applies once. Abort if the choice is unclear. The session expires after five minutes.</small></div>
    <div class="actions"><button class="light" data-supervise="abort">Abort run</button><button data-supervise="approve">Approve step →</button></div></div>`;
}
function detail(item) {
  if (!item) throw new Error('Campaign not found. Return to Workspace.');
  const fingerprint = JSON.stringify([item, studio.callbackReady, studio.pending, studio.authChallenge]);
  if (detail.last === fingerprint) return;
  detail.last = fingerprint;
  $('#detail').innerHTML =
    `<a href="#workspace">← Workspace</a><div class="row"><h1>${esc(item.name)}</h1>${badge(item.status)}</div>
    <p>${esc(item.target)} · ${item.agent} · ${item.mode} · ${trackerName(item.output)}${item.destination ? ' · ' + esc(item.destination) : ''}</p>
    ${item.profiles?.length ? `<p class="auth-review">Protected identities: ${item.profiles.map(esc).join(', ')}. Secret values are not shown.</p>` : '<p class="muted">Guest session</p>'}
    ${item.release?.planId?.startsWith('library-') ? '<small>Saved test · ' + esc(item.release.planId) + '</small>' : ''}
    ${migrationDetails(item)}
    ${roundTrail(item)}
    ${studio.pending?.campaign === item.id ? decisionPrompt(studio.pending) : ''}
    ${item.status === 'testing' && hasExitStep(item.script) && studio.pending?.campaign !== item.id
      ? '<button class="light" data-action="stop">Stop exit check</button>' : ''}
    <div id="detailGaps"></div>
    ${decision(item)}
    ${item.testOptions && item.testOptions.browser && appCatalog().find((a) => a.target === item.target)?.kind === 'web' ? `<small>Test conditions · ${[item.testOptions.browser, item.testOptions.locale, item.testOptions.timezone, item.testOptions.network === 'none' ? '' : item.testOptions.network].filter(Boolean).map(esc).join(' · ')}</small>` : ''}
    ${item.knowledge?.requirements?.length ? `<details><summary>Requirements · ${item.knowledge.requirements.filter((r) => r.checks.length).length} of ${item.knowledge.requirements.length} linked</summary><p>Text matches from the approved plan. Inspect the run to verify each outcome.</p>${item.knowledge.requirements.map((r) => `<p><strong>${esc(r.requirement)}</strong><small>${r.checks.map((c) => esc(c.title)).join(' · ') || 'No linked check'}</small></p>`).join('')}</details>` : ''}
    ${item.fixtureReceipt ? `<small>Fixture ${esc(item.fixtureReceipt.namespace)} · ${item.fixtureReceipt.cleaned ? 'Cleaned' : 'Check cleanup'}</small>` : ''}
    ${!['testing', 'reporting'].includes(item.status) && item.deliveries?.some((e) => ['error', 'pending'].includes(e.status)) ? `<article class="card"><h2>Tracker delivery needs review</h2><p>Check the tracker for this campaign and round. Retry only if the issue or comment did not arrive.</p><label><input type="checkbox" id="confirmMissing"> I checked and the delivery is missing</label><button data-action="reconcile">Retry delivery</button></article>` : ''}
    ${item.error ? `<pre>${esc(item.error)}</pre>` : ''}
    ${
      item.status === 'auth_required'
        ? `<div class="card auth-blocked"><b>${item.mfaPending?.length ? '2FA REQUIRED' : 'SIGN-IN REQUIRED'}</b><h2>${item.mfaPending?.length ? 'A person needs to complete sign-in' : item.mfaVerified ? '2FA verification is complete' : 'Authentication needs attention'}</h2><p>${item.mfaPending?.length ? 'This saved test is known to require a second factor. Use the runner browser for each identity below. Do not paste a code, push approval, recovery code, or security-key response into QA Buddy.' : item.mfaVerified ? 'Each required identity has been verified. Resume the same round within ten minutes. The saved test will then replay from the beginning.' : 'The runner could not verify a test identity. Verify the profile in Connections, then resume this exact round. No application defect was reported.'}</p>${item.mfaPending?.length ? `<div class="mfa-pending">${item.mfaPending.map((profile) => `<div><strong>${esc(profile)}</strong><small>${studio.authChallenge?.profile === profile && studio.authChallenge.target === item.target ? esc(challengeInstruction(studio.authChallenge)) : 'Open the runner browser and complete the provider prompt.'}</small><button data-action="verify" ${studio.authChallenge ? 'disabled' : ''} data-profile="${esc(profile)}">Open runner and verify 2FA →</button></div>`).join('')}</div>` : ''}<div class="actions"><button class="light" data-action="stop">Stop loop</button><button data-action="resume" ${item.mfaPending?.length ? 'disabled title="Complete every 2FA prompt first"' : ''}>Resume round →</button></div></div>`
        : item.status === 'waiting'
          ? `<div class="card"><h2>Verify the next build</h2>After deploying the fix, rerun this exact plan.
      ${retestFields(item)}
      ${studio.callbackReady ? `<details><summary>CI callback · POST to the API</summary><pre>${esc(studio.callbackBase)}/api/campaigns/${item.id}/ready\nAuthorization: Bearer $PACK_CALLBACK_TOKEN\nContent-Type: application/json\n\n${esc(JSON.stringify(deployment(item), null, 2))}</pre></details>` : ''}
      <div class="actions"><button class="light" data-action="stop">Stop loop</button><button data-action="retest">Retest now →</button></div></div>`
          : ''
    }
    <details><summary>Approved plan</summary><pre>${esc(item.script)}</pre></details>
    <div class="row"><h2>Round reports</h2><a download="jca-qa-buddy-${item.id}.json" href="${apiBase}/campaigns/${item.id}">↓ Download JSON</a></div>
    ${item.results
      .slice()
      .reverse()
      .map(
        (
          result,
        ) => `<article class="card"><div class="row"><strong>${esc(roundSummary(result))}</strong><a href="#result/${result.runId}/${item.id}">Inspect run →</a></div>
      ${(result.tests||[]).filter(t=>t.video).map(t=>'<p>'+esc(t.project+' · '+t.title)+'<br>'+esc(videoReceipt(t.video))+'</p>').join('')}
      ${result.healed?.length ? '<p>Auto-healed · ' + result.healed.map((entry) => esc(entry.project + ' · ' + entry.step + (entry.replacement ? ' → ' + entry.replacement : ''))).join('<br>') + '</p>' : ''}
      ${result.proposal ? '<p>Verified step changes await review in Knowledge → Project research and workflow changes.</p>' : ''}
      ${result.proposalError ? '<p>' + esc(result.proposalError) + '</p>' : ''}
      ${result.release ? `<small>${esc(result.release.provenance?.build || 'Unverified build')} · ${esc(result.release.underlying)} · ${esc(result.release.reason)}</small>` : ''}
      ${(result.tests || [])
        .map((test, i) => {
          const visual = test.quality?.visual;
          if (!visual?.candidateId) return '';
          const link = 'campaigns/' + item.id + '/visual/' + result.round + '/' + i;
          const change = visual.difference != null ? ' · ' + (visual.changedPixels && !visual.difference ? '&lt;0.01' : Number(visual.difference).toFixed(2)) + '% changed' : '';
          const bounds = visual.bounds ? ` Changed area ${visual.bounds.width}×${visual.bounds.height} at ${visual.bounds.x}, ${visual.bounds.y}.` : '';
          const pixels = visual.changedPixels != null ? ` ${visual.changedPixels} changed pixels.` : '';
          return `<details class="visual-review"><summary>Visual · ${esc(test.project)} · ${esc(test.title)} · ${esc(visual.state || 'Review')}${change}</summary><img loading="lazy" src="${apiBase}/${link}" alt="Guest capture for visual comparison" style="width:100%"><p>Approving replaces the reference image for this check under the same conditions. Run it again to compare.${esc(bounds + pixels)}</p>${['matched', 'approved'].includes(visual.state) ? '' : `<button class="light" data-approve-image="${link}">Approve as baseline</button>`}</details>`;
        })
        .join('')}
      <small>${date(result.startedAt)} · ${deliveryReceipt(result)}${item.receipts?.[result.round] ? ` · ${esc(item.receipts?.[result.round])}` : ''}</small>${result.failures.map((test) => `<details><summary>Investigate failure · ${esc(test.project)}</summary><ul>${triage(item, result, test, studio.campaigns).map(line => '<li>' + esc(line) + '</li>').join('')}</ul></details><pre>${esc(test.project)} · ${esc(test.title)}\n${esc(test.error.message)}</pre>${artifactLinks(test.artifacts)}`).join('')}</article>`,
      )
      .join('')}
    <button class="light" data-copy>Reuse plan</button>`;
  if (item.error || item.results.some(r => r.failed))
    discussion($('#detail'), api, studio.issueChannels, 'campaign:' + item.id);
}

function artifactLinks(artifacts = []) {
  return artifacts
    .filter(
      (file) => typeof file.path === 'string' && /^\/api\/evidence\/[a-f0-9-]{36}\.png$/.test(file.path),
    )
    .map(
      (file) =>
        `<a class="evidence-link" href="${esc(file.path)}" target="_blank" rel="noopener noreferrer">View ${esc(file.name || 'evidence')} ↗</a>`,
    )
    .join('');
}

async function render() {
  clearTimeout(timer);
  const request = ++version;
  const [route, id, parent] = location.hash.slice(1).split('/');
  const view = [
    'library',
    'intelligence',
    'builder',
    'connections',
    'desktop',
    'reports',
    'support',
    'runs',
    'detail',
    'result',
  ].includes(route)
    ? route
    : 'workspace';
  $('#error').hidden = true;
  document.querySelectorAll('main > section').forEach((section) => (section.hidden = section.id !== view));
  navigate(view);
  try {
    if (view === 'reports' || view === 'support' || view === 'result') {
      const root = $('#' + view);
      root.replaceChildren();
      root.setAttribute('aria-busy', 'true');
      try {
        if (view === 'reports') {
          const { renderReports } = await import('./reports.js');
          if (request === version) await renderReports(root);
        } else if (view === 'support') {
          const { renderSupport } = await import('./support.js');
          if (request === version)
            await renderSupport(root, { capture: () => issueCapture });
        } else {
          const [{ renderRun }, data] = await Promise.all([
            import('./run.js'),
            api('runs/' + encodeURIComponent(decodeURIComponent(id))),
          ]);
          if (request === version) {
            // Baseline changes rebuild the report. Keep the test assistant outside that subtree.
            const report = document.createElement('div');
            root.append(report);
            renderRun(report, data, parent);
            if (data.campaign) {
              const [current, tests] = await Promise.all([
                api('studio'),
                api('library').catch(() => catalogTests),
              ]);
              if (request !== version) return;
              const firstVisit = !studio;
              studio = current;
              catalogTests = tests;
              if (firstVisit) configure();
              const item = current.campaigns.find((c) => c.id === data.campaign.id);
              const result = item?.results.find((r) => r.runId === data.run.id);
              if (result) {
                reportContext = { item, result };
                const host = document.createElement('div');
                host.id = 'resultGaps';
                root.prepend(host);
                refreshAdvisor();
              }
            }
          }
        }
        if (request === version) $('#health').textContent = '● API connected';
      } finally {
        root.removeAttribute('aria-busy');
      }
      return;
    }
    const [data, summary] = await Promise.all([api('studio'), api('summary')]);
    if (request !== version) return;
    const first = !studio;
    studio = data;
    if (view === 'detail' && data.decisions) studio.pending = data.decisions.find((p) => p.campaign === id);
    if (first) configure();
    if (first && view !== 'library')
      void api('library')
        .then((tests) => {
          catalogTests = tests;
          refreshAdvisor();
        })
        .catch(() => {});
    $('#health').textContent = '● API connected';
    $('#pairDesktop').hidden = !manager();
    if (view === 'workspace') {
      workspace(summary);
      void setupWizard();
    }
    if (view === 'intelligence') {
      const { renderIntelligence } = await import('./intelligence.js');
      if (request === version)
        await renderIntelligence(
          api,
          appCatalog(),
          (item) => {
            if (openBuilder(item)) {
              $('#evidence').textContent = 'Mapped guest navigation · operator-supplied expected text';
              editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
          },
          studio.member,
        );
    }
    if (view === 'library') await loadLibrary();
    if (view === 'connections') {
      connections();
      void showConnectionPane(id);
    }
    if (view === 'desktop' && !recording) desktopOptions();
    if (view === 'detail') detail(studio.campaigns.find((item) => item.id === id));
    if (request === version) refreshAdvisor();
    if (view === 'runs') {
      const [runs, flakes] = await Promise.all([api('runs?limit=50'), api('flakes')]);
      $('#history').innerHTML = list(
        runs.map(
          (run) =>
            `<a class="entry" href="#result/${encodeURIComponent(run.id)}"><div class="grow">${esc(run.project)}<small>${date(run.started_at)} · ${run.duration_ms} ms</small></div>${run.passed}/${run.total} passed · ${run.flaky} flaky ${badge(run.status)} →</a>`,
        ),
        'No runs yet. Start a campaign in Workspace.',
      );
      $('#runQuery').oninput = () => {
        const q = $('#runQuery').value.toLowerCase().trim();
        const entries = [...document.querySelectorAll('#history .entry')];
        for (const entry of entries) entry.hidden = !entry.textContent.toLowerCase().includes(q);
        $('#noRuns').hidden = !entries.length || entries.some((entry) => !entry.hidden);
      };
      $('#runQuery').oninput();
      $('#flakes').innerHTML = list(
        flakes.map(
          (test) =>
            `<div class="entry"><div class="grow">${esc(test.test_key)}</div>${test.flaky_runs}/${test.runs} runs · ${Math.round(test.flake_score * 100)}%</div>`,
        ),
        'No inconsistent retries recorded.',
      );
    }
    if (
      request === version &&
      ((['workspace', 'detail'].includes(view) &&
        studio.campaigns.some(
          (item) =>
            (view === 'workspace' || item.id === id) &&
            ['testing', 'reporting', 'waiting', 'auth_required'].includes(item.status),
        )) ||
        (view === 'connections' &&
          (studio.authChallenge || [...authStatus.values()].some((status) => status.kind === 'pending'))))
    )
      timer = setTimeout(render, view === 'detail' ? 1000 : 3000);
  } catch (error) {
    $('#health').textContent = 'Check connection';
    showError(error);
  }
}

const editor = $('#script');
const draftKey = 'qa-buddy-review-v1';
let workflows = [];
let library;
let migration;
function migrationDetails(item) {
  if (!item.migration?.length) return '';
  return `<details><summary>Reviewed migration · source locations and coverage differences</summary>Rows reviewed for this plan: ${item.migration.length}<br>${item.migration.map(entry =>
    `<strong>${esc(entry.source)}</strong><pre>${esc(entry.sourceMap.join('\n'))}</pre>`).join('')}</details>`;
}
function reviewedMigration(script) {
  const evidence = exitMigration(script, migration);
  if (evidence === null) throw Error('The plan differs from the reviewed migration. Restore the approved steps or start a new campaign.');
  return evidence;
}
function reviewData() {
  const { docs, ...plan } = values();
  return {
    ...plan,
    name: $('#testName').value.trim(),
    script: editor.value,
    parameters: $('#parameters').value,
    migration,
  };
}
function resolvedScript() {
  if (!editor.value.includes('{{') && !$('#parameters').value.trim()) return editor.value;
  return expand(editor.value, JSON.parse($('#parameters').value.trim() || '{}'));
}
function autosave() {
  try {
    if (
      /fill [^=]*(password|passcode|passphrase|secret|api[ _-]?key|token|one.time code|otp|verification code)/i.test(
        editor.value,
      )
    ) {
      $('#saveStatus').textContent = 'Draft not saved. Use an authentication profile for credentials.';
      return;
    }
    preferences.setItem(draftKey, JSON.stringify(reviewData()));
    $('#saveStatus').textContent = 'Draft saved in this browser';
  } catch {
    $('#saveStatus').textContent = 'Browser storage unavailable. Save to the library.';
  }
}
function prepareReview(item) {
  $('#learnReceipt').hidden = true;
  $('#videoReceipt').hidden=true;
  const checks = appCatalog().find((a) => a.target === fields.target.value)?.outcomes || [];
  $('#outcomeTools').hidden = !checks.length;
  $('#outcomeName').replaceChildren(...checks.map((c) => new Option(c.name + ' · ' + c.type, c.name)));
  $('#outcomeRef').value = '';
  library = item?.revision ? { id: item.id, revision: item.revision } : undefined;
  $('#testName').value = item?.name || fields.namedItem('name').value;
  $('#parameters').value =
    item?.parameters ?? (Object.keys(item?.data || {}).length ? JSON.stringify(item.data) : '');
  $('#expectedText').value = '';
  $('#libraryTools').open = Boolean($('#parameters').value);
  $('#saveStatus').textContent = item?.revision ? 'Loaded revision ' + item.revision : '';
}
$('#review').addEventListener('input', autosave);
$('#manual').onclick = () => {
  if (!fields.namedItem('name').reportValidity()) return;
  fields.source.value = 'docs';
  fields.agent.value = 'Local';
  controls();
  if (!$('#testName').value) prepareReview();
  $('#evidence').textContent = 'Manual review';
  step(1);
};
$('#saveTest').onclick = async function () {
  this.disabled = true;
  try {
    const item = reviewData();
    const { parameters, ...plan } = item;
    const { id, revision } = await api('library', {
      ...plan, migration: reviewedMigration(resolvedScript()), data: JSON.parse(parameters.trim() || '{}'),
    });
    if (JSON.stringify(item) !== JSON.stringify(reviewData())) {
      $('#saveStatus').textContent = 'Saved revision ' + revision + '. New edits remain in the draft.';
      return;
    }
    library = { id, revision };
    void loadWorkflows();
    fields.agent.value = 'Local';
    fields.source.value = 'docs';
    controls();
    $('#saveStatus').textContent = 'Saved ' + item.name + ' · revision ' + revision;
    $('#error').hidden = true;
  } catch (error) {
    showError(error);
  } finally {
    this.disabled = false;
  }
};
async function loadLibrary() {
  const tests = await api('library');
  catalogTests = tests;
  const latest = latestTests(tests);
  const selector = $('#analyzeTest');
  selector.parentElement.hidden = !latest.length;
  selector.replaceChildren(...latest.map((item) => new Option(item.name + ' · ' + item.target, item.id)));
  librarySelection = latest[0];
  selector.onchange = () => {
    librarySelection = latest[selector.selectedIndex];
    refreshAdvisor();
  };
  function display() {
    const query = $('#librarySearch').value.toLowerCase();
    const seen = new Set();
    const matches = tests.filter((test) => {
      if (seen.has(test.id) && !$('#olderTests').checked) return false;
      seen.add(test.id);
      return [test.name, test.target, test.script].some((value) => value.toLowerCase().includes(query));
    });
    $('#savedTests').innerHTML = list(
      matches.map(
        (test) =>
          `<article class="entry"><div class="grow"><strong>${esc(test.name)} · v${test.revision}</strong>
      <small>${esc(test.target)} · ${esc(test.mode)} · ${date(test.saved)}</small>
      <details><summary>Inspect steps</summary><pre>${esc(test.script)}</pre></details>${migrationDetails(test)}</div>
      <button type="button">Open test</button></article>`,
      ),
      tests.length ? 'No matching tests.' : 'Save a test from Review to start your library.',
    );
    $('#savedTests')
      .querySelectorAll('button')
      .forEach((button, i) => (button.onclick = () => openBuilder(matches[i])));
  }
  $('#librarySearch').oninput = $('#olderTests').onchange = display;
  display();
  $('#restoreDraft').replaceChildren();
  try {
    const draft = JSON.parse(preferences.getItem(draftKey));
    if (draft) {
      const button = document.createElement('button');
      button.textContent = 'Restore draft · ' + draft.name;
      button.onclick = () => openBuilder(draft);
      const discard = document.createElement('button');
      discard.textContent = 'Discard draft';
      discard.className = 'light';
      discard.onclick = () => {
        preferences.removeItem(draftKey);
        $('#restoreDraft').replaceChildren();
      };
      $('#restoreDraft').append(button, discard);
    }
  } catch {
    /* Browser storage is optional. */
  }
}
async function loadWorkflows() {
  const target = fields.target.value;
  workflows = [];
  $('#workflow').replaceChildren();
  try {
    const tests = await api('library');
    if (fields.target.value !== target) return;
    catalogTests = tests;
    scheduleAdvisor();
    workflows = tests.filter((item) => item.target === target);
    $('#workflow').replaceChildren(
      ...workflows.map((item) => new Option(item.name + ' · v' + item.revision)),
    );
  } catch {
    $('#workflow').replaceChildren(new Option('Library unavailable'));
  }
}
function insertSteps(text) {
  const before = editor.value.slice(0, editor.selectionStart).split('\n').at(-1).trimEnd();
  const after = editor.value.slice(editor.selectionEnd).split('\n')[0].trimStart();
  const separator = text.includes('\n') || /^\s*(as |edge:)/.test(text) ? '\n' : ' | ';
  editor.setRangeText(
    (before && !before.endsWith('|') ? separator : '') +
      text +
      (after && !after.startsWith('|') ? separator : ''),
    editor.selectionStart,
    editor.selectionEnd,
    'end',
  );
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  editor.focus();
}
$('#insertOutcome').onclick = () => {
  const ref = $('#outcomeRef').value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(ref))
    return showError(Error('Use a synthetic reference such as QA-42.'));
  insertSteps('outcome ' + $('#outcomeName').value + ' ' + ref);
};
$('#insertWorkflow').onclick = () => {
  const item = workflows[$('#workflow').selectedIndex];
  if (item) {
    const text = expand(item.script, item.data);
    if (item.migration || migration) {
      const evidence = exitMigration(editor.value + '\n' + text, [
        ...(migration || []), ...(item.migration || []),
      ]);
      if (!evidence) return showError(Error('Open the reviewed revision separately in the library.'));
      migration = evidence;
    }
    if (text.includes('\n') || /^(as |edge:)/.test(text)) {
      editor.setSelectionRange(editor.value.length, editor.value.length);
      insertSteps(text);
    } else insertSteps(text);
  }
};
$('#reopen').onclick = () => {
  const text = $('#expectedText').value.trim();
  if (!text || text.includes('|')) return showError(Error('Enter expected text without pipes.'));
  insertSteps('reload | see ' + text);
};

function openBuilder(item) {
  advisor.reset();
  if (!studio) return showError(Error('Connect to the results API before starting a campaign.'));
  setup.reset();
  migration = item?.migration;
  $('#importStatus').textContent = '';
  editor.value = '';
  prepareReview(item);
  if (!item) $('#testName').value = '';
  delete fields.namedItem('name').dataset.recordedName;
  delivery.reset();
  resetExtras(item);
  configure();
  if (item) {
    const selected = appCatalog().find((a) => a.target === item.target);
    if (!selected) return showError(Error('This target is no longer configured.'));
    fields.kind.value = selected.kind;
    configureTargets();
    fields.execution.value = item.execution || 'unattended';
    for (const key of ['name', 'target', 'mode', 'agent', 'source']) fields[key].value = item[key];
    campaignProfileControls({ clear: true });
    const missing = (item.profiles || []).filter(
      (profile) => !setup.querySelector(`input[name="profiles"][value="${CSS.escape(profile)}"]`),
    );
    if (missing.length)
      return showError(
        Error(
          `Cannot reuse this protected plan. These identities are no longer configured: ${missing.join(', ')}.`,
        ),
      );
    for (const checkbox of setup.querySelectorAll('input[name="profiles"]'))
      checkbox.checked = (item.profiles || []).includes(checkbox.value);
    fields.agent.value = 'Local';
    fields.source.value = 'docs';
    editor.value = item.script;
    $('#evidence').textContent = 'Reused from ' + item.name;
    controls();
  }
  location.hash = 'builder';
  step(item ? 1 : 0);
  return true;
}

function startFirstCheck() {
  if (!openBuilder()) return;
  fields.kind.value = 'web';
  configureTargets();
  fields.target.value = studio.demo;
  if (!fields.target.value) return showError(Error('The local demo is unavailable.'));
  campaignProfileControls({ clear: true });
  fields.namedItem('name').value = 'First cart total';
  fields.agent.value = 'Local';
  fields.source.value = 'docs';
  fields.mode.value = 'standard';
  fields.docs.value = 'click Add to cart | see $13.75';
  fields.docs.dispatchEvent(new Event('input', { bubbles: true }));
  controls();
  $('#importStatus').textContent = 'Sample check loaded. Confirm the local coffee storefront, then draft and review it.';
  fields.docs.focus();
}

let catalogTests = [];
let librarySelection;
let reportContext;
const advisor = mountAdvisor({
  api,
  async supervise(token, approve) {
    await api('supervise', { token, approve });
    await render();
  },
  async apply(context, proposal, current) {
    if (/[\r\n]/.test(proposal)) throw Error('Add one scenario at a time.');
    if (context.mode === 'standard' && /^(as [\w.-]+:\s*)?edge:/.test(proposal))
      throw Error('Choose both or adversarial coverage before adding an edge scenario.');
    const input = context.item || values();
    if (!context.item && (input.target !== context.target || resolvedScript() !== context.script))
      throw Error('The draft changed. Check the current steps before adding this scenario.');
    if (context.script.split('\n').some((line) => line.trim() === proposal))
      throw Error('That scenario is already in the plan.');
    const script = [context.script.trim(), proposal].filter(Boolean).join('\n');
    const original = editor.value;
    const hash = location.hash;
    if (script.length > 12000 || [context.item?.script ?? original, proposal].join('\n').length > 12000)
      throw Error('This plan exceeds the script limit. Start a separate test.');
    await api('coverage', { script, mode: input.mode, target: input.target, profiles: input.profiles });
    if (
      !current() ||
      hash !== location.hash ||
      original !== editor.value ||
      (!context.item && JSON.stringify(input) !== JSON.stringify(values()))
    )
      throw Error('The test changed. Review your suggestion again.');
    if (context.item) {
      if (!openBuilder(context.item))
        throw Error('Check the target and identities before reusing this test.');
    } else if (!$('#setup').hidden) {
      $('#manual').click();
      if (!$('#setup').hidden) throw Error('Complete setup first.');
    } else step(1);
    editor.value = [editor.value.trim(), proposal].filter(Boolean).join('\n');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.focus();
  },
});
function refreshAdvisor() {
  if (!studio) return;
  const [route, id] = location.hash.slice(1).split('/');
  let context, host;
  if (route === 'builder') {
    const input = values();
    let script = editor.value;
    try {
      script = resolvedScript();
    } catch {
      /* A draft can have incomplete data. */
    }
    context = {
      ...input,
      script,
      migration,
      key: 'draft:' + input.target,
      phase: !$('#setup').hidden ? 'Setup' : !$('#review').hidden ? 'Review' : 'Delivery',
    };
    host = $('#builderGaps');
  } else {
    const item =
      route === 'detail'
        ? studio.campaigns.find((test) => test.id === id)
        : route === 'library'
          ? librarySelection
          : route === 'result'
            ? reportContext?.item
            : null;
    if (!item) return advisor.update(null);
    const result = route === 'result' ? reportContext.result : item.results?.at(-1);
    context = {
      item,
      key: route + ':' + (id || item.id),
      target: item.target,
      profiles: item.profiles,
      name: item.name,
      phase:
        route === 'library'
          ? 'Library · v' + item.revision
          : route === 'result'
            ? 'Round ' + result.round
            : item.status,
      kind: appCatalog().find((app) => app.target === item.target)?.kind,
      mode: item.mode,
      result,
      pending: route === 'detail' && studio.pending?.campaign === item.id ? studio.pending : null,
      script: item.revision ? expand(item.script, item.data) : item.script,
      docs: item.knowledge?.requirements?.map((entry) => entry.requirement).join('\n') || '',
    };
    host = $('#' + route + 'Gaps');
  }
  advisor.update({ ...context, campaigns: studio.campaigns, library: catalogTests }, host, studio.providers);
}
let refreshTimer;
function scheduleAdvisor() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshAdvisor, 150);
}
$('#builder').addEventListener('input', scheduleAdvisor);
$('#builder').addEventListener('change', scheduleAdvisor);

$('#mapDesktop').onclick = () => {
  const kind = appCatalog().find((a) => a.target === $('#intelTarget').value)?.kind;
  $('[name=surface][value=' + kind + ']').checked = true;
  desktopOptions();
  $('#desktopPath').value = $('#intelTarget').value;
  $('#desktopProfile').value = '';
  desktopOptions();
  location.hash = 'desktop';
};
$('#runRoute').onclick = () => runRoute(false);
$('#exploreGoal').onclick = () => runRoute(true);
$('#runTask').onclick = () => runRoute(true, true);
async function runRoute(explore, perform = false) {
  let current = recording;
  const vision = $('#routeVision').checked;
  const goal = $('#routeGoal').value.trim();
  const labels = $('#routeLabels')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const status = $('#routeStatus');
  if (!current?.learning) return void (status.textContent = 'Open a new guest learning session.');
  if (!goal) return void (status.textContent = 'Enter a feature or task first.');
  if (explore && labels.length)
    return void (status.textContent =
      'Use Navigate approved labels only, or clear the labels to let AI choose.');
  if (explore && !vision)
    return void (status.textContent =
      'Review the vision destination and approve sharing for this route first.');
  if (!explore && !labels.length)
    return void (status.textContent = 'Enter the labels you approve, one per line.');
  const task = perform
    ? {
        name: $('#workflowName').value.trim(),
        save: $('#saveWorkflow').checked,
        data: $('#taskData').value,
        destination: $('#taskDestination').value.trim(),
        expected: $('#taskExpected').value.trim(),
        rejection: $('#taskRejection').checked,
        sandbox: $('#taskSandbox').checked,
      }
    : {};
  if (perform && (!task.data.trim() || !task.expected || !task.destination))
    return void (status.textContent = 'Enter synthetic fields, destination text and the expected result.');
  if (perform && !task.sandbox)
    return void (status.textContent = 'Confirm the isolated test environment first.');
  const report = {
    goal,
    target: $('#desktopPath').value,
    started: new Date().toISOString(),
    destination: task.destination,
    expected: task.expected,
    rejection: task.rejection,
    actions: [],
    findings: [],
    status: 'blocked',
  };
  const taskContext = perform ? 'task:' + crypto.randomUUID() : null;
  let approval, reply;
  const stop = $('#stopRoute');
  let stopped = false;
  stop.hidden = !explore;
  stop.onclick = () => {
    stopped = true;
    questionController?.abort();
    status.textContent = 'Stopping after the current decision…';
  };
  $('#taskDiscussion').replaceChildren();
  $('#taskReport').hidden = $('#taskFindings').hidden = true;
  const fields = [
    ...document.querySelectorAll(
      '#routePanel input, #routePanel textarea, #routePanel button:not(#stopRoute)',
    ),
  ];
  const enabled = fields.filter((el) => !el.disabled);
  enabled.forEach((el) => (el.disabled = true));
  $('#routeHistory').replaceChildren();
  $('#routeSources').replaceChildren();
  $('#desktopRecorder').inert = $('#desktopControls').inert = true;
  try {
    for (let i = 0; i <= (perform ? 44 : 5); i++) {
      clearTimeout(recordingTimer);
      status.textContent = explore ? 'Inspecting screen ' + (i + 1) + '…' : 'Navigating approved labels…';
      const state = await api('record/navigate', {
        id: current.id,
        approved: true,
        vision,
        consent: vision,
        goal,
        labels,
        explore: explore && !perform,
        task: perform && (i ? true : task),
        approval, reply,
        continueRoute: i > 0 || !!reply,
      });
      if (recording !== current) return;
      renderRecording(state);
      current = recording;
      report.research = state.research;
      report.workflow = state.taskResult?.workflow;
      evidenceList($('#routeSources'),report.research,report.workflow);
      approval = reply = undefined;
      const question = state.clarification || (state.taskResult?.status === 'approval' && {
        id: state.taskResult.approval, proposal: state.taskResult.label, options: [],
      });
      if (question) {
        const cancelQuestion = () => api('record/cancelQuestion', { id: current.id, questionId: question.id });
        if (stopped || location.hash !== '#desktop') {
          await cancelQuestion();
          status.textContent = 'Stopped before the next step.';
          return;
        }
        status.textContent = state.guidance;
        questionController = new AbortController();
        stop.textContent = 'Stop now';
        reply = await askOperator($('#routeQuestion'), api, studio.issueChannels,
          question, perform, questionController.signal);
        questionController = undefined;
        stop.textContent = 'Stop after current decision';
        if (!reply || stopped || recording !== current || location.hash !== '#desktop') {
          if (recording === current) await cancelQuestion();
          status.textContent = 'Stopped before the next step.';
          return;
        }
        if (reply.approval) {
          approval = reply.approval;
          reply = undefined;
        } else i--; // A clarification does not consume an action slot.
        continue;
      }
      if (perform) {
        if (!state.learning) $('#routePanel').hidden = false;
        report.findings = state.taskResult?.findings || [];
        if (!state.more) report.status = state.taskResult?.status || 'blocked';
      }
      if (!state.more) {
        status.textContent = state.guidance;
        return;
      }
      const item = document.createElement('li');
      item.textContent = state.guidance;
      report.actions.push(state.guidance);
      $('#routeHistory').append(item);
      if (stopped || location.hash !== '#desktop') {
        status.textContent = 'Stopped. Review the current screen.';
        return;
      }
    }
  } catch (e) {
    status.textContent = e.message;
  } finally {
    if (perform && recording === current) {
      if (['exception', 'blocked', 'failed', 'needs review'].includes(report.status))
        discussion($('#taskDiscussion'), api, studio.issueChannels, taskContext);
      report.finished = new Date().toISOString();
      report.result = status.textContent;
      $('#taskRejection').checked = $('#taskSandbox').checked = false;
      $('#taskFindings').hidden = $('#taskReport').hidden = false;
      $('#taskFindings').textContent =
        'Task ' +
        report.status +
        ' · ' +
        report.findings.length +
        ' findings for review' +
        report.findings
          .map((finding) => '\nStep ' + finding.afterStep + ' · ' + finding.status + ' · ' + finding.observed)
          .join('');
      $('#taskReport').onclick = () => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(
          new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
        );
        link.download = 'qa-buddy-task.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      };
    }
    $('#desktopRecorder').inert = $('#desktopControls').inert = false;
    stop.hidden = true;
    if (recording === current) armRecordingTimer();
    enabled.forEach((el) => (el.disabled = false));
    $('#routeVision').checked = false;
  }
}
$('#visionAsk').onclick = async function () {
  const current = recording;
  this.disabled = true;
  $('#visionAnswer').textContent = 'Reading this preview…';
  $('#visionDraft').hidden = true;
  try {
    const result = await api('record/interpret', {
      id: current.id,
      previewId: current.previewId,
      consent: true,
      question: $('#visionQuestion').value,
    });
    if (recording !== current) return;
    $('#visionAnswer').textContent =
      (result.ocr ? 'Image + OCR' : 'Direct image') +
      ' · ' +
      result.answer +
      (result.selector ? ' · Suggested click ' + result.selector : '');
    $('#visionDraft').hidden = !result.selector;
    $('#visionDraft').onclick = () => {
      if (current !== recording) return;
      $('#desktopAction').value = 'click ' + result.selector;
      $('#desktopAction').focus();
    };
  } catch (e) {
    if (recording === current) $('#visionAnswer').textContent = e.message;
  } finally {
    this.disabled = false;
  }
};
$('#desktopPath').onchange = desktopOptions;
$('#desktopProfile').onchange = desktopOptions;
setup.onchange = delivery.onchange = () => {
  if (studio) controls();
};
fields.kind.addEventListener('change', () => {
  configureTargets();
  controls();
});
fields.target.addEventListener('change', () => {
  campaignProfileControls({ clear: true });
  controls();
});
document
  .querySelectorAll('[name=surface]')
  .forEach((input) => input.addEventListener('change', desktopOptions));
mountMigration({
  esc,
  api,
  catalog: () => studio ? appCatalog() : [],
  async refreshCatalog() {
    const { apps, targets } = await api('studio');
    if (!Array.isArray(apps)) throw Error('Application catalog unavailable.');
    studio.apps = apps;
    studio.targets = targets;
  },
  builderTarget: () => fields.target.value,
  builderMode: () => fields.mode.value,
  existing: () => fields.docs.value,
  existingMigration: () => migration,
  apply(text, startNew, app, entries = []) {
    if (!studio) throw Error('Connect to the results API before adding a batch.');
    if (startNew) {
      if (!openBuilder()) throw Error('Unable to open campaign setup.');
      if (app.kind !== 'unselected') {
        fields.kind.value = app.kind;
        configureTargets();
        fields.target.value = app.target;
        campaignProfileControls({ clear: true });
      }
    }
    if (app.kind !== 'unselected' && fields.target.value !== app.target) throw Error('Select a configured campaign target.');
    const combined = [...(migration || []), ...entries];
    if (combined.length) {
      const evidence = exitMigration(text, combined);
      if (!evidence) throw Error('Start a separate campaign with the reviewed migration rows.');
      migration = evidence;
    }
    fields.source.value = 'docs';
    fields.docs.value = text;
    fields.docs.dispatchEvent(new Event('input', { bubbles: true }));
    controls();
    $('#importStatus').textContent = 'Batch added. Check the environment and planner before drafting.';
    fields.docs.focus();
  },
});
$('#file').onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const picker = event.target;
  const status = $('#importStatus');
  picker.value = '';
  picker.disabled = true;
  try {
    const { importDocument } = await import('./documents.js');
    const text = await importDocument(file);
    const combined = [fields.docs.value.trimEnd(), text].filter(Boolean).join('\n');
    if (combined.length > fields.docs.maxLength)
      throw new Error('Adding this file would exceed 16,000 characters. Start a separate batch.');
    fields.docs.value = combined;
    fields.docs.dispatchEvent(new Event('input', { bubbles: true }));
    status.textContent = `Added ${file.name}. Review the requirements before drafting.`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    picker.disabled = false;
  }
};
document.addEventListener('submit', async (event) => {
  if (!event.target.closest('#builder')) return;
  event.preventDefault();
  const button = event.submitter;
  if (!button) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Working…';
  try {
    if (event.target === setup) {
      if (fields.source.value === 'record') {
        document.querySelector('[name=surface][value="' + fields.kind.value + '"]').checked = true;
        desktopOptions();
        $('#desktopPath').value = fields.target.value;
        desktopProfileControls(fields.target.value);
        if (selectedProfiles().length > 1) throw Error('Choose one identity to record a workflow.');
        $('#desktopProfile').value = selectedProfiles()[0]?.id || '';
        desktopOptions();
        location.hash = 'desktop';
        return;
      }
      const input = values();
      if (input.profiles.length && input.agent !== 'Local' && input.source === 'explore') {
        throw new Error(
          'Authenticated exploration uses the Local planner. Choose Local or use documentation.',
        );
      }
      const learned = await knowledge.draft(input, migration);
      const plan =
        typeof learned === 'string'
          ? { script: learned, evidence: 'Local learning draft · review the proposed changes below.' }
          : learned || (await api('learn', input));
      if (JSON.stringify(input) !== JSON.stringify(values())) throw new Error('Setup changed. Draft again.');
      $('#evidence').textContent = plan.evidence;
      $('#script').value = plan.script;
      prepareReview();
      autosave();
      knowledge.preview(plan.script);
      step(1);
    } else if (event.target === $('#review')) {
      const input = values();
      const script = resolvedScript();
      reviewedMigration(script);
      const preview = await api('coverage', {
        script,
        mode: input.mode,
        target: input.target,
        profiles: input.profiles,
      });
      showCoverage($('#coveragePreview'), preview);
      $('#fixtureFields').hidden =
        !/(?:^|[|:\n])\s*(?:click(?:-image)?|choose|fill|upload) /i.test(script) && !studio.fixtureReady;
      const { count } = await api('learn/validate', {
        execution: input.execution,
        script,
        mode: input.mode,
        target: input.target,
        profiles: input.profiles,
      });
      renderProfileSummary();
      $('#recap').textContent =
        `${input.name} · ${input.target} · ${input.mode} · ${count} scenario${count === 1 ? '' : 's'}`;
      if (script !== resolvedScript()) throw Error('Steps changed. Review again.');
      $('#healingFields').hidden =
        !library ||
        !appCatalog().some(
          (app) => app.target === input.target && !app.remote && ['web', 'electron'].includes(app.kind),
        );
      $('#resolvedSteps').textContent = script;
      step(2);
    } else {
      const { docs, ...input } = values();
      const script = resolvedScript();
      if (script !== $('#resolvedSteps').textContent) throw Error('Review the changed script again.');
      const item = await api('campaigns', {
        ...input,
        ...gateInputs(delivery),
        library,
        video:videoOptions('campaign'),
        adaptive: $('#adaptive').checked,
        askAgain: $('#askAgain').checked,
        autoHeal: !$('#healingFields').hidden && $('#autoHeal').checked,
        fixture: routing.fixture.value,
        ...knowledge.payload(),
        migration: reviewedMigration(script),
        script,
        output: routing.output.value,
        limit: routing.loop.checked ? Number(routing.limit.value) : 1,
        repair: routing.loop.checked && routing.repair.checked,
      });
      setIntro(false);
      location.hash = `detail/${item.id}`;
    }
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.desktopAction || data.recordStep) $('#error').hidden = true;
  const item = studio?.campaigns.find((entry) => location.hash === `#detail/${entry.id}`);
  if ('certificate' in data) {
    window.print();
    return;
  }
  if ('refresh' in data) return render();
  if ('back' in data) return step(Number(data.back));
  if ('firstCheck' in data) return startFirstCheck();
  if ('new' in data || 'copy' in data) return openBuilder(item);
  if (data.desktopAction) {
    button.disabled = true;
    try {
      if (data.desktopAction === 'launch') await startDesktop();
      if (data.desktopAction === 'snapshot') await recordDesktopStep('snapshot');
      if (['windows', 'selectWindow'].includes(data.desktopAction)) {
        const id = recording.id;
        const state = await api('record/' + data.desktopAction, { id, choice: data.choice ? Number(data.choice) : undefined });
        if (recording?.id === state.id) renderRecording(state);
      }
      if (data.desktopAction === 'lookup') {
        const current = recording;
        const name = $('#windowsSelector').value.trim();
        $('#windowsDetail').textContent = '';
        if (!name) throw Error('Enter an exact name or @id:AutomationId.');
        const detail = await api('record/lookup', { id: current.id, name });
        if (current !== recording) return;
        if (detail.paused) renderRecording(detail);
        else if (name === $('#windowsSelector').value.trim()) {
          $('#windowsDetail').textContent = [
            detail.controlType, detail.enabled ? 'Enabled' : 'Disabled',
            detail.patterns.length ? 'UIA patterns · ' + detail.patterns.join(', ') : 'No UIA patterns reported',
          ].join(' · ');
        }
      }
      if (data.desktopAction === 'record') {
        const step = $('#desktopAction').value.trim();
        if (!step) throw new Error('Describe the visible step to record, or select a discovered control.');
        await recordDesktopStep(step);
        $('#desktopAction').value = '';
      }
      if (data.desktopAction === 'stop-record') await finishDesktop();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = data.desktopAction === 'launch' ? !!recording : !recording ||
        (data.desktopAction === 'record' && !!recording.paused);
    }
    return;
  }
  if (data.recordStep) {
    try {
      if (data.recordStep.startsWith('fill ')) {
        $('#desktopAction').value = data.recordStep + ' = ';
        $('#desktopAction').focus();
        return;
      }
      await recordDesktopStep(data.recordStep);
    } catch (error) {
      showError(error);
    }
    return;
  }
  if (data.supervise && studio?.pending) {
    button.disabled = true;
    try {
      await api('supervise', {
        token: studio.pending.token,
        choice: $('#decisionChoice')?.value ? Number($('#decisionChoice').value) : undefined,
        remember: data.supervise === 'approve' && Boolean($('#rememberChoice')?.checked),
        note: $('#decisionNote')?.value || '',
        approve: data.supervise === 'approve',
      });
      await render();
    } catch (error) {
      showError(error);
      button.disabled = false;
    }
    return;
  }
  if (button.id === 'saveIdentity') {
    const target = $('#identityApp').value;
    const profile = $('#identityId').value.trim();
    const message = $('#identityMessage');
    button.disabled = true;
    try {
      await api('auth/create', {
        target,
        profile,
        label: $('#identityLabel').value.trim(),
        verifyText: $('#identityMarker').value.trim(),
        mfa: $('#identityMfa').checked,
      });
      $('#createIdentity').open = false;
      for (const input of document.querySelectorAll('#createIdentity input')) {
        if (input.type === 'checkbox') input.checked = false;
        else input.value = '';
      }
      await render();
      message.textContent = 'Created ' + profile + '. Choose Verify sign-in below to save a session.';
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (button.id === 'saveWebTarget') {
    const message = $('#siteMessage');
    button.disabled = true;
    try {
      const result = await api('auth/site', {
        id: $('#siteId').value.trim(),
        label: $('#siteLabel').value.trim(),
        path: $('#sitePath').value.trim(),
        allowedLoginOrigins: $('#siteOrigins')
          .value.split(/\n/)
          .map((value) => value.trim())
          .filter(Boolean),
      });
      $('#createWebTarget').open = false;
      for (const input of document.querySelectorAll('#createWebTarget input, #createWebTarget textarea'))
        input.value = '';
      message.textContent = `Added ${result.target}. Create a sign-in profile next.`;
      await render();
      $('#identityApp').value = result.target;
      $('#createIdentity').open = true;
      $('#identityId').focus();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (data.auth) {
    const authKey = `${data.target}/${data.profile}`;
    const status = document.querySelector(`[data-auth-status="${CSS.escape(authKey)}"]`);
    authStatus.set(authKey, {
      kind: 'pending',
      message:
        data.auth === 'verify'
          ? 'Verifying sign-in on the runner…'
          : data.auth === 'mfa'
            ? 'Updating the second-factor requirement…'
            : 'Removing saved session from the runner…',
    });
    if (status) {
      status.className = 'auth-status pending';
      status.textContent = authStatus.get(authKey).message;
    }
    button.disabled = true;
    try {
      if (data.auth === 'verify')
        setTimeout(() => {
          if (location.hash === '#connections' && authStatus.get(authKey)?.kind === 'pending') render();
        }, 550);
      await api(`auth/${data.auth}`, {
        target: data.target,
        profile: data.profile,
        mfa: data.mfa === 'true',
      });
      authStatus.set(authKey, {
        kind: 'success',
        message:
          data.auth === 'verify'
            ? 'Sign-in verified. This identity is ready for a campaign.'
            : data.auth === 'mfa'
              ? 'Second-factor requirement updated.'
              : 'Saved session removed.',
      });
      await render();
    } catch (error) {
      authStatus.set(authKey, {
        kind: 'failure',
        message: error.message,
      });
      if (status) {
        status.className = 'auth-status failure';
        status.textContent = authStatus.get(authKey).message;
      }
      await render();
      showError(error);
      button.disabled = false;
    }
    return;
  }
  if (data.approveImage) {
    button.disabled = true;
    try {
      await api(data.approveImage + '/approve', {});
      detail.last = null;
      await render();
    } catch (error) {
      button.disabled = false;
      showError(error);
    }
    return;
  }
  if (data.action === 'reconcile' && !$('#confirmMissing')?.checked)
    return showError(Error('Confirm the receipt is missing before retrying.'));
  if (data.action && item) {
    button.disabled = true;
    try {
      await api(`campaigns/${item.id}/${data.action}`, actionPayload(item, button));
      detail.last = null;
      await render();
    } catch (error) {
      showError(error);
      button.disabled = false;
    }
  }
});
let issueCapture = '';
window.onhashchange = (event) => {
  // Leaving the desktop stops the recorder and removes its preview.
  issueCapture = location.hash === '#support' && new URL(event.oldURL || location.href).hash === '#desktop'
    ? $('#desktopPreview')?.src || '' : '';
  if (location.hash !== '#support') {
    $('#support')._supportAbort?.abort();
    $('#support').replaceChildren();
  }
  if (connectionPane && connectionPane !== 'applications') {
    const previous = $('#' + connectionPane);
    previous.hidden = true;
    previous.replaceChildren();
  }
  connectionPane = undefined;
  if (location.hash.startsWith('#detail/')) {
    detail.last = undefined;
    $('#detail').textContent = 'Loading campaign…';
  }
  advisor.update(null);
  reportContext = null;
  if (location.hash !== '#desktop') abandon();
  window.scrollTo(0, 0);
  render();
};
render();
void import('./support.js').then(({ startSupportPolling }) =>
  startSupportPolling(() => {
    $('#supportReady').hidden = false;
  }),
);
