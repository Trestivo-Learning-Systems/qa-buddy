import { observeWindowsBackend } from '../runner/step-syntax.mjs';

export function observeRunnerResponse(apps, path, body, result) {
  let observation;
  if (path === 'intelligence') {
    if (body?.action === 'discovery') {
      if (!result?.backend) return;
      observation = result;
    } else observation = result?.preview?.diagnostic;
  } else if (path.startsWith('record/') && result?.controls) observation = result;
  if (!observation) return;
  const target = result.target ?? body?.target;
  observeWindowsBackend(apps.find((app) => app.target === target), observation.backend);
}

export function mountPairing(root, { api, esc, refresh, appCatalog }) {
  let code;
  async function render() {
    let data;
    try {
      data = await api('pairing');
    } catch (error) {
      root.textContent = error.message;
      return;
    }
    const managed = data.managedHosts || [];
    root.innerHTML = `<h2>Remote runner pairing</h2><p>Download a desktop runner from <a href="#connections/components">Downloads</a>. Use the same application ID on both machines. The one-time code expires in 10 minutes.</p>
      <form id="pairStart"><label>Runner label<input name="label" maxlength="80" required placeholder="Windows QA" /></label>
      <label>Application ID<input name="id" maxlength="80" required placeholder="windows-qa" /></label>
      <label>Application type<select name="kind"><option value="windows">Windows app</option><option value="macos">macOS app</option><option value="web">Web</option><option value="electron">Electron</option></select></label>
      <label>Connection<select name="connection">${data.outbound ? '<option value="outbound">Outbound HTTPS from runner</option>' : ''}<option value="manual">Existing loopback tunnel</option>${managed.length ? '<option value="managed">Managed SSH tunnel</option>' : ''}</select></label>
      <p id="outboundInfo" hidden>Start the runner on the desktop and enter <strong>${esc(location.origin)}</strong> and the new code. No incoming desktop port is needed. For self-signed tests, compare the server fingerprint under Administration → Network.</p>
      <label id="manualEndpoint">API-host tunnel endpoint<input name="endpoint" placeholder="http://127.0.0.1:4181" /></label>
      <label id="managedEndpoint" hidden>Configured SSH host alias<select name="sshHost">${managed.map((host) => `<option value="${esc(host)}">${esc(host)}</option>`).join('')}</select></label>
      <label id="managedPort" hidden>Runner loopback port<input name="sshPort" type="number" min="1024" max="65535" value="4180" /></label><button>Generate pairing code</button></form>
      <div id="pairCode" role="status"></div><div id="pairedRunners">${data.runners.length ? data.runners.map((runner) => `<div class="entry"><div class="grow"><strong>${esc(runner.label)}</strong><small>${esc(runner.kind)} · ${esc(runner.runner)}</small></div><button class="light" data-verify="${esc(runner.target)}">Verify</button><button class="light" data-disconnect="${esc(runner.target)}">Disconnect</button></div>`).join('') : '<p>No paired runners.</p>'}</div>`;
    const start = root.querySelector('#pairStart');
    const connection = start.elements.connection;
    const toggleConnection = () => {
      const useManaged = connection.value === 'managed';
      const outbound = connection.value === 'outbound';
      root.querySelector('#outboundInfo').hidden = !outbound;
      root.querySelector('#manualEndpoint').hidden = useManaged || outbound;
      root.querySelector('#managedEndpoint').hidden = !useManaged;
      root.querySelector('#managedPort').hidden = !useManaged;
      start.elements.endpoint.required = !useManaged && !outbound;
    };
    connection.onchange = toggleConnection;
    toggleConnection();
    start.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const input = Object.fromEntries(new FormData(start));
        if (input.connection === 'managed')
          input.tunnel = { host: input.sshHost, remotePort: Number(input.sshPort) };
        if (input.connection === 'outbound') {
          input.outbound = true;
          delete input.endpoint;
        }
        delete input.connection;
        delete input.sshHost;
        delete input.sshPort;
        const next = await api('pairing/start', input);
        code = next.code;
        root.querySelector('#pairCode').innerHTML =
          `<p>Before ${new Date(next.expiresAt).toLocaleTimeString()}, open Start Runner on the test machine and enter this code at its pairing prompt. Leave the runner open, then verify the connection.</p><pre>${esc(code)}</pre><p id="pairError" role="alert"></p><button type="button" id="finishPair">Verify and connect</button>`;
        root.querySelector('#finishPair').onclick = async () => {
          try {
            await api('pairing/finish', { code });
            code = null;
            await refresh();
            await render();
          } catch (error) {
            root.querySelector('#pairError').textContent =
              error.message +
              ' Keep the runner open with the pairing code and retry, or generate a new code.';
          }
        };
      } catch (error) {
        root.querySelector('#pairCode').textContent = error.message;
      }
    };
    root.querySelectorAll('[data-disconnect]').forEach(
      (button) =>
        (button.onclick = async () => {
          try {
            await api('pairing/disconnect', { target: button.dataset.disconnect });
            await refresh();
            await render();
          } catch (error) {
            root.querySelector('#pairCode').textContent = error.message;
          }
        }),
    );
    root.querySelectorAll('[data-verify]').forEach(
      (button) =>
        (button.onclick = async () => {
          const target = button.dataset.verify;
          const updateBackend = (backend) => {
            const app = appCatalog().find((entry) => entry.target === target);
            if (app?.kind === 'windows' && app.remote) app.backend = backend;
          };
          button.disabled = true;
          try {
            updateBackend(undefined);
            const status = await api('pairing/verify', { target });
            if (status.configured && Array.isArray(status.issues) && !status.issues.length) updateBackend(status.backend);
            root.querySelector('#pairCode').textContent = status.configured
              ? status.busy
                ? 'Runner is connected and busy.'
                : status.issues?.length
                  ? 'Connected. ' + status.issues.join(' ')
                  : 'Runner is connected and ready.'
              : 'Runner is connected but does not have the selected application.';
          } catch (error) {
            updateBackend(undefined);
            root.querySelector('#pairCode').textContent = error.message;
          } finally {
            button.disabled = false;
          }
        }),
    );
  }
  return { render };
}
