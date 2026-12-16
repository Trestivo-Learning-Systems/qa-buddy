import { preferences } from './scope.js';
export function mountSetup(root, { api, esc, startDemo }) {
  const key = 'qa-buddy-setup-collapsed';
  async function refresh(force = false) {
    root.innerHTML =
      '<article class="card setup-wizard" aria-busy="true"><h2>Getting QA Buddy ready</h2><p>Checking local services and the browser…</p></article>';
    try {
      const status = await api(force ? 'setup/prepare' : 'setup/status', force ? {} : undefined);
      const checks = status.checks
        .map(
          (check) =>
            `<li><span aria-label="${check.ok ? 'Ready' : 'Needs attention'}">${check.ok ? '●' : '○'}</span> <strong>${esc(check.label)}</strong><small>${esc(check.detail)}${check.ok ? '' : ' · ' + esc(check.fix)}</small>${check.id === 'browser' && !check.ok ? '<button class="light" type="button" data-setup-chromium>Install Chromium</button>' : ''}</li>`,
        )
        .join('');
      const preference = preferences.getItem(key);
      const collapsed = preference ? preference === 'closed' : status.ready;
      root.innerHTML = `<article class="card setup-wizard ${collapsed ? 'collapsed' : ''}">
        <b>SETUP · 3 OF 3</b>
        <div class="row"><h2>${status.ready ? 'This computer is ready' : 'Finish local setup'}</h2><button class="light" type="button" data-setup-dismiss>${collapsed ? 'Show details' : 'Collapse'}</button></div>
        <div data-setup-details ${collapsed ? 'hidden' : ''}><p>${esc(status.next)}</p><ul>${checks}</ul></div>
        <div class="actions">
          <button class="light" type="button" data-setup-refresh>Check again</button>
          <button type="button" data-setup-open ${status.ready ? '' : 'disabled'}>Open guided campaign</button>
        </div>
        ${status.ready ? '' : '<small>Run the local launcher to complete missing steps. It keeps private settings on this computer.</small>'}
      </article>`;
      root.querySelector('[data-setup-refresh]').onclick = () => refresh(true);
      root.querySelector('[data-setup-open]').onclick = () => startDemo();
      root.querySelector('[data-setup-chromium]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        event.currentTarget.textContent = 'Installing Chromium…';
        try {
          await api('components/install', { component: 'chromium' });
          await refresh(true);
        } catch (error) {
          button.disabled = false;
          button.textContent = 'Retry Chromium installation';
          button.closest('li').querySelector('small').textContent = error.message;
        }
      });
      root.querySelector('[data-setup-dismiss]').onclick = () => {
        preferences.setItem(key, collapsed ? 'open' : 'closed');
        refresh();
      };
    } catch (error) {
      root.innerHTML = `<article class="card setup-wizard"><h2>Setup check unavailable</h2><p>${esc(error.message)}</p><button class="light" type="button" data-setup-refresh>Check again</button></article>`;
      root.querySelector('[data-setup-refresh]').onclick = () => refresh(true);
    }
  }
  return { refresh };
}
