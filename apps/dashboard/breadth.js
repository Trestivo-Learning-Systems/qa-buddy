const option = (value, label, selected) =>
  `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`;

const defaults = {
  browser: 'chromium',
  network: 'none',
  locale: '',
  timezone: '',
  checks: { accessibility: false, visual: false, performance: false, api: false },
};

export function readTestOptions(root) {
  const form = root.querySelector('[data-test-options]');
  if (!form) return structuredClone(defaults);
  const field = (name) => form.querySelector(`[name="${name}"]`);
  const value = (name) => field(name)?.value || '';
  const checked = (name) => Boolean(field(name)?.checked);
  return {
    browser: value('test-browser') || 'chromium',
    network: value('test-network') || 'none',
    locale: value('test-locale'),
    timezone: value('test-timezone'),
    checks: {
      accessibility: checked('test-a11y'),
      visual: checked('test-visual'),
      performance: checked('test-performance'),
      api: checked('test-api'),
    },
  };
}

export function renderTestOptions(root, savedOptions = {}) {
  const saved = { ...defaults, ...savedOptions, checks: { ...defaults.checks, ...savedOptions.checks } };
  root.innerHTML = `<details class="test-options" data-test-options>
    <summary><span>Test conditions</span><small>Browser, resilience and evidence</small></summary>
    <div class="test-options-grid">
      <label>Browser<select name="test-browser">
        ${option('chromium', 'Chromium', saved.browser)}
        ${option('firefox', 'Firefox', saved.browser)}
        ${option('webkit', 'WebKit', saved.browser)}
      </select></label>
      <label>Network<select name="test-network">
        ${option('none', 'Normal', saved.network)}
        ${option('slow3g', 'Slow connection', saved.network)}
        ${option('offline', 'Offline', saved.network)}
      </select></label>
      <label>Locale<select name="test-locale">
        ${option('', 'Application default', saved.locale)}
        ${option('en-US', 'English · United States', saved.locale)}
        ${option('en-GB', 'English · United Kingdom', saved.locale)}
        ${option('fr-FR', 'French · France', saved.locale)}
        ${option('de-DE', 'German · Germany', saved.locale)}
        ${option('es-ES', 'Spanish · Spain', saved.locale)}
        ${option('ja-JP', 'Japanese · Japan', saved.locale)}
      </select></label>
      <label>Time zone<select name="test-timezone">
        ${option('', 'Application default', saved.timezone)}
        ${option('UTC', 'UTC', saved.timezone)}
        ${option('America/Chicago', 'Chicago', saved.timezone)}
        ${option('America/New_York', 'New York', saved.timezone)}
        ${option('Europe/London', 'London', saved.timezone)}
        ${option('Europe/Berlin', 'Berlin', saved.timezone)}
        ${option('Asia/Tokyo', 'Tokyo', saved.timezone)}
      </select></label>
    </div>
    <fieldset class="test-probes"><legend>Additional evidence</legend>
      <label><input type="checkbox" name="test-a11y"${saved.checks.accessibility ? ' checked' : ''}/> Basic accessibility checks</label>
      <label><input type="checkbox" name="test-visual"${saved.checks.visual ? ' checked' : ''}/> Visual fingerprint</label>
      <label><input type="checkbox" name="test-performance"${saved.checks.performance ? ' checked' : ''}/> Navigation timing</label>
      <label><input type="checkbox" name="test-api"${saved.checks.api ? ' checked' : ''}/> Allow read-only API assertions</label>
    </fieldset>
    <p class="muted">Each browser requires a local Playwright browser install. Offline mode is intended for an already-loaded journey. Visual fingerprints identify change. They become comparison baselines only after you approve them. API steps only permit same-origin <code>GET</code> requests. File upload steps can only use synthetic files in <code>data/fixtures</code>.</p>
  </details>`;
}
