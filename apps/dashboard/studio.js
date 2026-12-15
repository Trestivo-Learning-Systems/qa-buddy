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
};
const badge = (status) => `<span class="badge ${esc(status)}">${esc(labels[status] || status)}</span>`;
const list = (rows, empty) =>
  rows.length ? `<div class="list">${rows.join('')}</div>` : `<div class="empty">${empty}</div>`;
const setup = $('#setup');
const delivery = $('#delivery');
const fields = setup.elements;
const routing = delivery.elements;
const values = () => ({
  ...Object.fromEntries(new FormData(setup)),
  docs: fields.source.value === 'docs' ? fields.docs.value : '',
});
let studio;
let timer;
let version = 0;

async function api(path, body) {
  const response = await fetch(
    `/api/${path}`,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function showError(error) {
  $('#error').hidden = false;
  $('#error').textContent = error.message;
  $('#error').scrollIntoView();
}

const trackerName = name => name === 'ADO' ? 'Azure DevOps (ADO)' : name;

function configure() {
  const option = (value, label, enabled = true) =>
    `<option value="${esc(value)}" ${enabled ? '' : 'disabled'}>${esc(label)}${enabled ? '' : ' · setup needed'}</option>`;
  fields.target.innerHTML = studio.targets.map((url) => option(url, url)).join('');
  fields.agent.innerHTML = studio.providers
    .map(({ name, model, enabled }) => option(name, model ? `${name} · ${model}` : name, enabled))
    .join('');
  routing.output.innerHTML = Object.entries(studio.routes)
    .map(([name, destination]) =>
      option(name, destination ? `${trackerName(name)} · ${destination}` : trackerName(name), !!destination),
    )
    .join('');
  routing.repair.disabled = !studio.repairReady;
  $('#repairHint').textContent = studio.repairReady
    ? 'Requests a fix after each failure with rounds remaining.'
    : 'Set PACK_REPAIR_URL and PACK_REPAIR_TOKEN to connect a repair service.';
  $('#callback').textContent = studio.callbackReady
    ? 'Resume manually or signal readiness from CI with the callback.'
    : 'Resume manually after deployment. Set PACK_CALLBACK_TOKEN for CI callbacks.';
  controls();
}

function controls() {
  $('#document').hidden = fields.source.value !== 'docs';
  $('#privacy').textContent =
    fields.agent.value === 'Local'
      ? 'Built-in rules. No model or API key required.'
      : `Drafting sends ${fields.source.value === 'docs' ? 'your requirements' : 'the page accessibility snapshot'} to ${fields.agent.value}.`;
  $('#options').hidden = !routing.loop.checked;
  routing.limit.disabled = !routing.loop.checked;
}

function step(index) {
  $('#error').hidden = true;
  document.querySelectorAll('form').forEach((form, position) => (form.hidden = index !== position));
  document
    .querySelectorAll('.steps span')
    .forEach((span, position) => span.classList.toggle('active', position === index));
  window.scrollTo(0, 0);
  $('form:not([hidden]) :is(input,textarea,select)').focus({ preventScroll: true });
}

function roundTrail(item) {
  const marks = item.results.map(result => {
    const outcome = result.failed ? 'failed' : 'passed';
    const label = `Round ${result.round}: ${result.passed} passed, ${result.failed} failed`;
    return `<span class="mark ${outcome}" role="img" aria-label="${label}" title="${label}">${result.failed ? '×' : '✓'}</span>`;
  });
  if (item.results.length < item.round) {
    marks.push(`<span class="mark" role="img" aria-label="Round ${item.round}: ${esc(item.status)}">${item.status === 'error' ? '!' : '…'}</span>`);
  }
  return `<span class="trail">${marks.join('')}<span>Round ${item.round} of ${item.limit}</span></span>`;
}

const guide = $('#guide');
const search = $('#guideSearch');
const topics = [...guide.querySelectorAll('details')];
let intro = true;
try { intro = localStorage.getItem('jca:intro') !== 'done'; } catch {}
function setIntro(show) {
  intro = show;
  $('#welcome').hidden = !show;
  try { localStorage.setItem('jca:intro', show ? 'show' : 'done'); } catch {}
}
$('#dismiss').onclick = () => { setIntro(false); render(); };
$('#help').onclick = () => {
  guide.showModal();
  search.focus();
};
$('#closeGuide').onclick = () => guide.close();
$('#replay').onclick = () => {
  guide.close();
  setIntro(true);
  location.hash = 'workspace';
  $('#welcome').scrollIntoView({block:'center'});
};
function filterGuide() {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let count = 0;
  for (const topic of topics) {
    const content = topic.textContent.toLowerCase();
    topic.hidden = !words.every(word => content.includes(word));
    topic.open = words.length ? !topic.hidden : topic === topics[0];
    if (!topic.hidden) count++;
  }
  $('#guideCount').textContent = count ? count + (count === 1 ? ' topic' : ' topics') : 'No matching topics. Try “planner”, “JSON” or “retest”.';
  guide.scrollTop = 0;
}
search.oninput = filterGuide;
filterGuide();

function workspace(summary) {
  const items = studio.campaigns;
  $('#welcome').hidden = !intro;
  $('#campaigns').hidden = !items.length && intro;
  $('#campaigns').previousElementSibling.hidden = !items.length && intro;
  $('#stats').innerHTML = [
    [summary.runs, 'Total runs'],
    [summary.tests, 'Checks run'],
    [items.filter((item) => item.status === 'waiting').length, 'Awaiting fix'],
  ]
    .map(([count, label]) => `<div><strong>${count}</strong>${label}</div>`)
    .join('');
  $('#campaigns').innerHTML = list(
    items.map(
      (item) =>
        `<a class="entry" href="#detail/${item.id}"><div class="grow">${esc(item.name)}<small>${esc(item.target)} · ${item.mode} · ${item.agent}</small></div>${roundTrail(item)} ${badge(item.status)} →</a>`,
    ),
    '<b>START HERE</b><h2>Try the coffee storefront</h2><p>Explore the included demo and review its cart checks before testing.</p><button class="light" data-new>Draft my first plan →</button>',
  );
}

function connections() {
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
        row(trackerName(name), destination || (name === 'ADO' ? 'PACK_ADO_ORG + PACK_ADO_PROJECT + PACK_ADO_PAT' : `See PACK_${name.toUpperCase()}_* in .env.example`), destination),
      ),
      row('Repair webhook', 'PACK_REPAIR_URL + PACK_REPAIR_TOKEN', studio.repairReady),
      row('Ready callback', 'PACK_CALLBACK_TOKEN', studio.callbackReady),
    ]) +
    '<p>Configuration indicates settings only. Connectivity is checked during use.</p>';
}

function deliveryReceipt(result) {
  const label = esc(result.delivery);
  const url = result.workItem?.url;
  return url?.startsWith('https://dev.azure.com/')
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`
    : label;
}

function detail(item) {
  if (!item) throw new Error('Campaign not found. Return to Workspace.');
  const fingerprint = JSON.stringify([item, studio.callbackReady]);
  if (detail.last === fingerprint) return;
  detail.last = fingerprint;
  $('#detail').innerHTML =
    `<a href="#workspace">← Workspace</a><div class="row"><h1>${esc(item.name)}</h1>${badge(item.status)}</div>
    <p>${esc(item.target)} · ${item.agent} · ${item.mode} · ${trackerName(item.output)}${item.destination ? ' · ' + esc(item.destination) : ''}</p>
    ${roundTrail(item)}
    ${item.error ? `<pre>${esc(item.error)}</pre>` : ''}
    ${
      item.status === 'waiting'
        ? `<div class="card"><h2>Verify the next build</h2>After deploying the fix, rerun this exact plan.
      ${studio.callbackReady ? `<details><summary>CI callback · POST to the API</summary><pre>${esc(studio.callbackBase)}/api/campaigns/${item.id}/ready\nAuthorization: Bearer $PACK_CALLBACK_TOKEN\nContent-Type: application/json\n\n{"round":${item.round}}</pre></details>` : ''}
      <div class="actions"><button class="light" data-action="stop">Stop loop</button><button data-action="retest">Retest now →</button></div></div>`
        : ''
    }
    <details><summary>Approved plan</summary><pre>${esc(item.script)}</pre></details>
    <div class="row"><h2>Round reports</h2><a download="jca-qa-buddy-${item.id}.json" href="/api/campaigns/${item.id}">↓ Download JSON</a></div>
    ${item.results
      .slice()
      .reverse()
      .map(
        (
          result,
        ) => `<article class="card"><div class="row"><strong>Round ${result.round} · ${result.passed} passed · ${result.failed} failed</strong><a href="#result/${result.runId}/${item.id}">Inspect run →</a></div>
      <small>${date(result.startedAt)} · ${deliveryReceipt(result)}${item.receipts?.[result.round] ? ` · ${esc(item.receipts?.[result.round])}` : ''}</small>${result.failures.map((test) => `<pre>${esc(test.project)} · ${esc(test.title)}\n${esc(test.error.message)}</pre>`).join('')}</article>`,
      )
      .join('')}
    <button class="light" data-copy>Reuse plan</button>`;
}

async function render() {
  clearTimeout(timer);
  const request = ++version;
  const [route, id, parent] = location.hash.slice(1).split('/');
  const view = ['builder', 'connections', 'runs', 'detail', 'result'].includes(route) ? route : 'workspace';
  $('#error').hidden = true;
  document.querySelectorAll('main section').forEach((section) => (section.hidden = section.id !== view));
  document
    .querySelectorAll('nav a')
    .forEach((link) => link.toggleAttribute('aria-current', link.hash === `#${view}`));
  try {
    const [data, summary] = await Promise.all([api('studio'), api('summary')]);
    if (request !== version) return;
    const first = !studio;
    studio = data;
    if (first) configure();
    $('#health').textContent = '● Runner online';
    if (view === 'workspace') workspace(summary);
    if (view === 'connections') connections();
    if (view === 'detail') detail(studio.campaigns.find((item) => item.id === id));
    if (view === 'runs') {
      const [runs, flakes] = await Promise.all([api('runs?limit=50'), api('flakes')]);
      $('#history').innerHTML = list(
        runs.map(
          (run) =>
            `<a class="entry" href="#result/${encodeURIComponent(run.id)}"><div class="grow">${esc(run.project)}<small>${date(run.started_at)} · ${run.duration_ms} ms</small></div>${run.passed}/${run.total} passed · ${run.flaky} flaky ${badge(run.status)} →</a>`,
        ),
        'No runs yet. Start a campaign in Workspace.',
      );
      $('#flakes').innerHTML = list(
        flakes.map(
          (test) =>
            `<div class="entry"><div class="grow">${esc(test.test_key)}</div>${test.flaky_runs}/${test.runs} runs · ${Math.round(test.flake_score * 100)}%</div>`,
        ),
        'No inconsistent retries recorded.',
      );
    }
    if (view === 'result') {
      const { run, tests, artifacts } = await api(`runs/${id}`);
      $('#result').innerHTML =
        `<a href="${parent && /^[a-f0-9-]+$/.test(parent) ? `#detail/${parent}` : '#runs'}">← Back</a><h1>${esc(run.project)}</h1>${badge(run.status)} ${date(run.started_at)} · ${run.duration_ms} ms` +
        list(
          tests.map(
            (test) =>
              `<div class="entry"><div class="grow">${esc(test.title)}<small>${esc(test.project)} · ${esc(test.location)} · ${test.retries} retries · ${test.duration_ms} ms</small>${test.error_message ? `<pre>${esc(test.error_message)}</pre>` : ''}</div>${badge(test.status)}</div>`,
          ),
          'No checks',
        ) +
        artifacts.map((file) => `<pre>${esc(file.name)}: ${esc(file.path)}</pre>`).join('');
    }
    if (
      request === version &&
      ['workspace', 'detail'].includes(view) &&
      studio.campaigns.some(
        (item) =>
          (view === 'workspace' || item.id === id) &&
          ['testing', 'reporting', 'waiting'].includes(item.status),
      )
    )
      timer = setTimeout(render, 3000);
  } catch (error) {
    $('#health').textContent = 'Check connection';
    showError(error);
  }
}

setup.onchange = delivery.onchange = controls;
$('#file').onchange = async (event) => {
  const file = event.target.files[0];
  if (file) fields.docs.value = await file.text();
};
document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Working…';
  try {
    if (event.target === setup) {
      const input = values();
      const plan = await api('learn', input);
      if (JSON.stringify(input) !== JSON.stringify(values())) throw new Error('Setup changed. Draft again.');
      $('#evidence').textContent = plan.evidence;
      $('#script').value = plan.script;
      step(1);
    } else if (event.target === $('#review')) {
      const input = values();
      const { count } = await api('learn/validate', { script: $('#script').value, mode: input.mode });
      $('#recap').textContent =
        `${input.name} · ${input.target} · ${input.mode} · ${count} scenario${count === 1 ? '' : 's'}`;
      step(2);
    } else {
      const { docs, ...input } = values();
      const item = await api('campaigns', {
        ...input,
        script: $('#script').value,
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
  const item = studio?.campaigns.find((entry) => location.hash === `#detail/${entry.id}`);
  if ('refresh' in data) return render();
  if ('back' in data) return step(Number(data.back));
  if ('new' in data || 'copy' in data) {
    setup.reset();
    delivery.reset();
    configure();
    if (item) {
      for (const key of ['name', 'target', 'mode', 'agent', 'source']) fields[key].value = item[key];
      $('#script').value = item.script;
      $('#evidence').textContent = 'Reused from ' + item.name;
      controls();
    }
    location.hash = 'builder';
    step(item ? 1 : 0);
  }
  if (data.action && item) {
    button.disabled = true;
    try {
      await api(`campaigns/${item.id}/${data.action}`, { round: item.round });
      detail.last = null;
      await render();
    } catch (error) {
      showError(error);
      button.disabled = false;
    }
  }
});
window.onhashchange = () => {
  window.scrollTo(0, 0);
  render();
};
render();
