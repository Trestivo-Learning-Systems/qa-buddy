import { apiBase } from './scope.js';
const format = (bytes) => (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + ' MB';

export function mountComponents(root, { api, esc, manager = false }) {
  async function entry(name, endpoint, details) {
    try {
      const info = await api(endpoint);
      return `<article class="component-ready"><h3>${esc(name)}</h3><p>${esc(details)}</p><a class="button" href="${apiBase}/${endpoint}.zip" id="${endpoint.split('/')[1]}Zip" download>Download ${esc(name)}</a><small>${format(info.bytes)} · SHA-256 <code>${esc(info.sha256)}</code></small></article>`;
    } catch (error) {
      return `<article><h3>${esc(name)}</h3><p>${esc(details)}</p><small>${esc(error.message)}</small></article>`;
    }
  }
  async function render() {
    const diagnostic = await api('components').catch(() => ({}));
    const chromium = diagnostic.chromium ? 'Chromium ready' : 'Chromium needs download';
    const tesseract = diagnostic.tesseract ? 'OCR ready' : 'OCR unavailable';
    root.innerHTML =
      '<h2>Components</h2><p>Verify the displayed checksum and extract the whole package. Use Open Dashboard to sign in to a team server or Start Runner to pair a desktop. Downloads contain no app catalog, credentials or test evidence.</p><div class="component-grid">' +
      (await entry('Windows runner', 'downloads/windows', 'Windows x64 · UI Automation agent and runtime.')) +
      (await entry('macOS runner', 'downloads/macos', 'Apple silicon · Accessibility agent and runtime.')) +
      `</div><details><summary>Browsers and OCR</summary><p>${esc(chromium)} · ${esc(tesseract)}</p>${diagnostic.chromium || !manager ? '' : '<button class="light" type="button" data-component="chromium">Install Chromium</button>'}<p>Firefox and WebKit use <code>npm run install:matrix</code>. OCR assertions require Tesseract on the runner PATH. On macOS, install it with <code>brew install tesseract</code>. Both are optional for native desktop checks.</p></details>`;
    root.querySelector('[data-component="chromium"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      event.currentTarget.textContent = 'Installing Chromium…';
      try {
        await api('components/install', { component: 'chromium' });
        await render();
      } catch (error) {
        button.disabled = false;
        button.textContent = error.message + ' Retry';
      }
    });
  }
  return { render };
}
