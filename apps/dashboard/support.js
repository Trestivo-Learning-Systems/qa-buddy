import { apiBase } from './scope.js';

const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export const statusText = (status) =>
  ({
    queued: 'Queued for review',
    reviewing: 'Reviewing',
    fixing: 'Fix in progress',
    testing: 'Testing',
    'needs-review': 'Needs review',
    ready: 'Build ready',
  })[status] || String(status || 'Received').replace(/[_-]/g, ' ');

export function captureBytes(dataUrl) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl || '');
  if (!match) return 0;
  return (
    Math.floor((match[1].length * 3) / 4) - (match[1].endsWith('==') ? 2 : match[1].endsWith('=') ? 1 : 0)
  );
}

async function request(path = '', body) {
  const key = 'qaBuddy.reporterDevice';
  if (!localStorage.getItem(key)) localStorage.setItem(key, crypto.randomUUID());
  const response = await fetch(
    apiBase + '/support' + path + '?device=' + encodeURIComponent(localStorage.getItem(key)),
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  );
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Issue request could not be sent.');
  return data;
}

let pollStarted = false;
const readyReports = new Set();
/** Polls the reporter-scoped support endpoint. It does not change installed code. */
export async function startSupportPolling(onReady = () => {}) {
  if (pollStarted) return;
  pollStarted = true;
  const check = async () => {
    try {
      const state = await request();
      if (state.enabled === false) return;
      for (const report of state.reports || []) {
        if (report.release?.url && !readyReports.has(report.id)) {
          readyReports.add(report.id);
          onReady(report);
        }
      }
      window.dispatchEvent(new CustomEvent('qa-support-status', { detail: state }));
    } catch {
      // The existing connection indicator covers service outages. Keep the app usable.
    }
  };
  await check();
  setInterval(check, 5 * 60 * 1000);
}

function releaseLink(release) {
  return release?.url
    ? `<a href="${esc(release.url)}" target="_blank" rel="noopener">${esc(release.version || 'Open build')} ↗</a>`
    : '';
}

function reportList(reports) {
  return reports.length
    ? reports
        .map(
          (report) =>
            `<article><div><strong>${esc(report.title)}</strong><small>${esc(statusText(report.status))} · ${esc(new Date(report.createdAt).toLocaleString())}</small></div>${releaseLink(report.release)}</article>`,
        )
        .join('')
    : '<p class="empty">No issues submitted from this workspace.</p>';
}

function display(root, state) {
  const reports = Array.isArray(state.reports) ? state.reports : [];
  root.innerHTML = `<div class="support-head"><div><h1>Report an issue</h1><p>Your notes and any screenshot you choose to attach go to JCA for review with Codex. Use synthetic data only. This browser checks for a new build every five minutes while QA Buddy is open. Updates are installed manually. A current supervised capture is attached only after you review and opt in.</p></div></div>
    <form id="supportForm" class="support-form">
      <label>What happened?<input name="title" maxlength="160" required placeholder="Short issue title" /></label>
      <label>Details<textarea name="description" rows="6" maxlength="6000" required placeholder="Steps, expected result, actual result and any synthetic reference."></textarea></label>
      <label class="support-capture"><input name="capture" type="checkbox" /> Include the current supervised capture after review <small id="captureStatus"></small></label>
      <label>Or select a saved QA Buddy capture (PNG up to 1 MB)
        <input name="savedCapture" type="file" accept="image/png" />
      </label>
      <p class="support-note">Do not include passwords, patient data, account numbers, one-time codes or other sensitive information.</p>
      <button type="submit">Send issue for review</button><output id="supportNotice" role="status"></output>
    </form>
    <h2>Submitted issues</h2><div class="support-list">${reportList(reports)}</div>`;
}

export async function renderSupport(root, { capture = () => {} } = {}) {
  root._supportAbort?.abort();
  const events = new AbortController();
  root._supportAbort = events;
  const generation = String(Number(root.dataset.supportGeneration || 0) + 1);
  root.dataset.supportGeneration = generation;
  let state = await request();
  if (events.signal.aborted) return;
  if (state.enabled === false) {
    root.innerHTML =
      '<h1>Report an issue</h1><p class="empty">Issue reporting is not configured for this QA Buddy installation.</p>';
    return;
  }
  display(root, state);
  const form = root.querySelector('#supportForm');
  const captureToggle = form.elements.capture;
  const captureStatus = root.querySelector('#captureStatus');
  let reviewedCapture = '';
  const preview = document.createElement('img');
  preview.className = 'support-preview';
  preview.alt = 'Capture selected for issue review';
  preview.hidden = true;
  const saved = form.elements.savedCapture;
  saved.parentElement.after(preview);
  saved.onchange = async () => {
    const file = saved.files[0];
    captureToggle.checked = false;
    reviewedCapture = '';
    preview.hidden = true;
    preview.removeAttribute('src');
    if (!file) return;
    const notice = root.querySelector('#supportNotice');
    notice.textContent = '';
    if (file.type !== 'image/png' || file.size > 1024 * 1024) {
      saved.value = '';
      notice.textContent = 'Choose a PNG no larger than 1 MB.';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (file !== saved.files[0]) return;
      if (!String(reader.result).startsWith('data:image/png;base64,iVBORw0KGgo')) {
        saved.value = '';
        notice.textContent = 'Choose a valid PNG capture.';
        return;
      }
      reviewedCapture = reader.result;
      preview.src = reviewedCapture;
      preview.hidden = false;
    };
    reader.readAsDataURL(file);
  };
  const updateCapture = () => {
    const bytes = captureBytes(capture());
    captureToggle.disabled = !bytes || bytes > 1024 * 1024;
    captureStatus.textContent = !bytes
      ? 'No current capture available.'
      : bytes > 1024 * 1024
        ? 'Capture exceeds 1 MB.'
        : `Current capture ${Math.ceil(bytes / 1024)} KB.`;
  };
  captureToggle.onchange = () => {
    if (!captureToggle.checked) {
      reviewedCapture = '';
      preview.hidden = true;
      preview.removeAttribute('src');
      return;
    }
    saved.value = '';
    const proposed = capture();
    if (!captureBytes(proposed) || captureBytes(proposed) > 1024 * 1024) {
      captureToggle.checked = false;
      return updateCapture();
    }
    reviewedCapture = proposed;
    preview.src = reviewedCapture;
    preview.hidden = false;
  };
  updateCapture();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    const notice = root.querySelector('#supportNotice');
    const image = reviewedCapture;
    if (saved.files.length && !image) {
      notice.textContent = 'Wait for the PNG preview.';
      return;
    }
    if (captureToggle.checked && (!captureBytes(image) || captureBytes(image) > 1024 * 1024))
      return updateCapture();
    button.disabled = true;
    saved.disabled = captureToggle.disabled = true;
    try {
      const result = await request('', {
        title: form.elements.title.value.trim(),
        description: form.elements.description.value.trim(),
        ...(image ? { capture: image } : {}),
      });
      notice.textContent = `Issue ${result.id} sent for review.`;

      form.reset();
      reviewedCapture = '';
      preview.hidden = true;
      preview.removeAttribute('src');
      updateCapture();
      try {
        state = await request();
        if (!events.signal.aborted)
          root.querySelector('.support-list').innerHTML = reportList(state.reports || []);
      } catch {
        notice.textContent += ' Status refresh pending.';
      }
    } catch (error) {
      notice.textContent = error.message;
    } finally {
      saved.disabled = false;
      updateCapture();
      button.disabled = false;
    }
  };
  const refresh = (event) => {
    if (!root.isConnected || root.dataset.supportGeneration !== generation) return;
    state = event.detail;
    root.querySelector('.support-list').innerHTML = reportList(state.reports || []);
  };
  window.addEventListener('qa-support-status', refresh, { signal: events.signal });
}
