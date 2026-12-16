import { decisionFor } from './decisions.mjs';
import { resolveAction } from './healing.mjs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { matchTemplate, ocrText } from './visual.mjs';
import {
  AuthenticationRequired,
  captureInteractive,
  prepareAuthentication,
  restoreSessionStorage,
  signIn,
  verifyElectronAuthentication,
  verifyNativeAuthentication,
} from './auth.mjs';

const validKinds = new Set(['web', 'electron', 'windows', 'macos']);
const nameOf = (value) =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
function requireUnique(count) {
  if (count > 1)
    throw new Error(`Ambiguous action. Found ${count} visible controls with this name. Use a unique accessible name.`);
}

function exact(controls, name, roles) {
  const matches = controls.filter((control) => roles.includes(control.role) && control.name === name);
  requireUnique(matches.length);
  return matches[0];
}
const safeChildEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/(?:^ELECTRON_RUN_AS_NODE|^NODE_OPTIONS|^PACK_|API[_-]?KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL|AWS_|AZURE_|OPENAI_|ANTHROPIC_|GEMINI_)/i.test(
          key,
        ),
    ),
  );

class JsonLineAgent {
  constructor(command, args = []) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: safeChildEnv() });
    this.child.stdout.setEncoding('utf8');
    this.child.stdin.on('error', (error) => this.fail(error));
    this.pending = [];
    this.buffer = '';
    this.error = '';
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let line;
      while ((line = this.buffer.indexOf('\n')) >= 0) {
        const raw = this.buffer.slice(0, line);
        this.buffer = this.buffer.slice(line + 1);
        const next = this.pending.shift();
        if (!next || !raw.trim()) continue;
        try {
          const response = JSON.parse(raw);
          response.ok
            ? next.resolve(response)
            : next.reject(new Error(response.error || 'Native agent failed'));
        } catch (error) {
          next.reject(new Error(`Native agent returned invalid JSON: ${error.message}`));
        }
      }
    });
    this.child.stderr.on('data', (chunk) => (this.error += chunk));
    this.child.once('error', (error) => this.fail(error));
    this.child.once('exit', (code) =>
      this.fail(new Error(`Native agent exited (${code}): ${this.error.trim()}`)),
    );
  }
  fail(error) {
    while (this.pending.length) this.pending.shift().reject(error);
  }
  call(message) {
    if (!this.child.stdin.writable) return Promise.reject(new Error('Native agent is not running'));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.fail(Error('Native agent did not respond in 25 seconds.'));
        this.child.kill();
      }, 25000);
      this.pending.push({
        resolve(value) {
          clearTimeout(timeout);
          resolve(value);
        },
        reject(err) {
          clearTimeout(timeout);
          reject(err);
        },
      });
      this.child.stdin.write(JSON.stringify(message) + '\n');
    });
  }
  async close() {
    try {
      await this.call({ op: 'close' });
    } catch {}
    this.child.kill();
  }
}

function nativeCommand(app) {
  if (app.agent) return { command: resolve(app.agent), args: [] };
  const envName = app.kind === 'windows' ? 'QA_BUDDY_WINDOWS_AGENT' : 'QA_BUDDY_MACOS_AGENT';
  return {
    command:
      process.env[envName] ||
      resolve(
        app.kind === 'windows'
          ? 'artifacts/windows-agent/QABuddy.DesktopAgent.exe'
          : 'infra/macos/agent/qa-buddy-macos-agent',
      ),
    args: [],
  };
}

// Probe the configured agent without launching or interacting with the target app.
export async function runnerReadiness(app) {
  if (app.kind === 'web') {
    try {
      const { chromium } = await import('playwright');
      await lstat(chromium.executablePath());
      return [];
    } catch {
      return ['Install Chromium and Playwright on the runner.'];
    }
  }
  if (!(await lstat(app.path).catch(() => null)))
    return ['The approved application is missing on this runner.'];
  if (app.kind === 'electron') return [];
  if (process.platform !== (app.kind === 'macos' ? 'darwin' : 'win32'))
    return ['Choose a runner on the matching operating system.'];
  const { command, args } = nativeCommand(app);
  if (!(await lstat(command).catch(() => null))) return ['Install the native agent on the runner.'];
  const agent = new JsonLineAgent(command, args);
  try {
    const probe = await agent.call({ op: 'readiness', path: app.path });
    if (app.kind === 'macos') {
      const issues = [];
      if (!probe.accessibility) issues.push('Allow Accessibility for the runner on this Mac.');
      if (!probe.screenCapture)
        issues.push('Allow Screen Recording on this Mac for image checks and screenshots.');
      return issues;
    }
    return [];
  } catch {
    return [
      app.kind === 'macos'
        ? 'Update the macOS runner and verify its permissions.'
        : 'Check the approved app folder, interactive desktop and Windows agent.',
    ];
  } finally {
    agent.child.kill();
  }
}

async function browserControls(page) {
  return page
    .locator('button,a,input,textarea,select,[role="button"],[role="textbox"]')
    .evaluateAll((elements) =>
      elements
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.visibility !== 'hidden' && style.display !== 'none' && element.getClientRects().length;
        })
        .slice(0, 120)
        .map((element) => ({
          enabled: !element.matches(':disabled,[aria-disabled="true"]'),
          // Never include field values in discovery: they may contain credentials.
          name: (
            element.getAttribute('aria-label') ||
            element.labels?.[0]?.textContent ||
            element.textContent ||
            element.getAttribute('placeholder') ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim(),
          role: element.matches('input,textarea,[role="textbox"]')
            ? 'input'
            : element.matches('button,a[href],[role="button"]')
              ? 'button'
              : 'text',
        }))
        .filter((control) => control.name),
    );
}

function parseStep(step) {
  const action = step.match(
    /^(click-image|available|click|fill|upload|reload|see|absent|ocr|image|api|status)\b/,
  );
  if (!action) throw new Error(`Unsupported desktop step: ${step}`);
  return { action: action[1], value: step.slice(action[0].length).trim() };
}

const fixturesRoot = () => resolve(process.env.QA_BUDDY_FIXTURES_DIR || 'data/fixtures');

async function safeFixture(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name) || name.includes('..'))
    throw Error('Choose a fixture file name without folders.');
  const file = resolve(fixturesRoot(), name);
  if (!file.startsWith(fixturesRoot() + sep)) throw Error('Fixture is outside the approved fixture folder.');
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile() || info.size > 5 * 1024 * 1024)
    throw Error('Fixture is missing or larger than 5 MB. Put a synthetic file in data/fixtures.');
  return {
    name,
    mimeType:
      {
        txt: 'text/plain',
        csv: 'text/csv',
        pdf: 'application/pdf',
        png: 'image/png',
        json: 'application/json',
      }[name.split('.').pop().toLowerCase()] || 'application/octet-stream',
    buffer: await readFile(file),
  };
}

function browserEngine(name, { chromium, firefox, webkit }) {
  const engines = { chromium, firefox, webkit };
  if (!Object.hasOwn(engines, name || 'chromium'))
    throw Error('Browser must be Chromium, Firefox or WebKit.');
  return engines[name || 'chromium'];
}

async function webSession(app, { mobile, execution, profile, verify, onChallenge, mfa, testOptions = {} }) {
  // Native-only distributions do not need Playwright or browser binaries.
  const { default: playwright } = await import('playwright');
  const isElectron = app.kind === 'electron';
  const browser = testOptions.browser || 'chromium';
  const authentication = isElectron
    ? null
    : await prepareAuthentication(app, profile, verify === true, mfa === true);
  const interactive =
    ['interactive', 'password'].includes(authentication?.profile?.method) &&
    (authentication?.profile?.mfa || authentication?.profile?.method === 'interactive') &&
    verify === true;
  let runtime;
  let context;
  let networkActive = false;
  try {
    runtime = isElectron
      ? await playwright._electron.launch({ executablePath: app.path, args: app.args || [], env: safeChildEnv() })
      : await browserEngine(browser, playwright).launch({
          headless: interactive ? false : execution !== 'visible',
          env: safeChildEnv(),
        });
    context = isElectron
      ? null
      : await runtime.newContext({
          ...authentication.context,
          serviceWorkers: 'block',
          viewport: { width: mobile ? 360 : 1366, height: 800 },
          ...(testOptions.locale ? { locale: testOptions.locale } : {}),
          ...(testOptions.timezone ? { timezoneId: testOptions.timezone } : {}),
        });
  } catch (error) {
    await runtime?.close().catch(() => {});
    throw error;
  }
  let page;
  let sessionStorageRestore;
  try {
    page = isElectron ? await runtime.firstWindow({ timeout: 15000 }) : await context.newPage();
    if (isElectron && mobile) await page.setViewportSize({ width: 360, height: 800 });
    if (!isElectron) {
      sessionStorageRestore = await restoreSessionStorage(page, authentication);
      const target = new URL(app.path);
      if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Web targets must use HTTP(S).');
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!authentication.origins.has(url.origin)) return route.abort();
        // The initial document must load before an offline or delayed journey can be assessed.
        if (networkActive && testOptions.network === 'offline') return route.abort('internetdisconnected');
        if (networkActive && testOptions.network === 'slow3g')
          await new Promise((resolve) => setTimeout(resolve, 400));
        if (!authentication.authorization) return route.continue();
        // Keep the Authorization header out of redirect chains and browser-wide headers.
        try {
          const response = await route.fetch({
            headers: { authorization: authentication.authorization },
            maxRedirects: 0,
            timeout: 12000,
          });
          if (response.status() >= 300 && response.status() < 400) return await route.abort();
          await route.fulfill({ response });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      await context.routeWebSocket(/.*/, (socket) => socket.close());
      let response;
      try {
        response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 12000 });
      } finally {
        await sessionStorageRestore?.dispose();
        sessionStorageRestore = null;
      }
      if (!response?.ok()) {
        if (authentication.profile && [401, 403].includes(response?.status()))
          throw new AuthenticationRequired('Authentication is required before this campaign can run.');
        throw new Error(`Target unavailable (${response?.status() || 'no response'})`);
      }
      networkActive = true;
      if (authentication.profile?.method === 'password' && !(authentication.profile.mfa && !verify)) {
        try {
          await signIn(page, authentication);
        } catch (error) {
          if (!(error instanceof AuthenticationRequired) || !interactive) throw error;
          onChallenge?.(error.challenge || authentication.profile.challenge || 'unknown');
        }
      }
      if (interactive) await captureInteractive(page, authentication, onChallenge);
      else if (authentication.profile?.method !== 'password' || authentication.profile.mfa)
        await authentication.verify(page);
    } else if (profile) await verifyElectronAuthentication(page, app, profile);
  } catch (error) {
    await sessionStorageRestore?.dispose();
    await runtime.close().catch(() => {});
    throw error;
  }

  page.setDefaultTimeout(4000);
  let lastResponse;
  const screenshot = () => page.screenshot({ type: 'png', scale: 'css' });
  const visual = async () => {
    const png = await screenshot();
    return { sha256: createHash('sha256').update(png).digest('hex'), bytes: png.length, png };
  };
  const snapshot = async () => ({
    text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim().slice(0, 16000),
    controls: await browserControls(page),
    truncated:
      (await page.locator('button,a,input,textarea,select,[role="button"],[role="textbox"]').count()) > 120,
    windowIdentity: createHash('sha256').update(page.url().split(/[?#]/)[0]).digest('hex'),
  });
  const control = (name) =>
    page
      .getByRole('button', { name, exact: true })
      .or(page.getByRole('link', { name, exact: true }))
      .filter({ visible: true });
  const uniqueControl = async (matches) => {
    await matches.first().waitFor();
    const controls = await matches.elementHandles();
    requireUnique(controls.length);
    if (!controls.length) throw Error('Control changed during lookup.');
    return controls[0];
  };
  return {
    verifyIdentity: () =>
      isElectron ? verifyElectronAuthentication(page, app, profile) : authentication.verify(page),
    snapshot,
    inspectDecision: (step) => decisionFor(page, step, mobile),
    screenshot,
    async checkLayout() {
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
        throw new Error('Horizontal overflow');
    },
    async quality(options = {}) {
      const requested = { ...testOptions, ...options, checks: { ...testOptions.checks, ...options.checks } };
      const result = { accessibility: [], visual: null, performance: null };
      if (requested.checks?.accessibility) {
        result.accessibility = await page.evaluate(() => {
          const problems = [];
          if (!document.documentElement.lang) problems.push('Document has no language.');
          document.querySelectorAll('img').forEach((image) => {
            if (!image.hasAttribute('alt')) problems.push('Image missing alt text.');
          });
          document.querySelectorAll('input,select,textarea').forEach((field) => {
            if (field.type !== 'hidden' && !field.labels?.length && !field.getAttribute('aria-label'))
              problems.push('Input lacks a label.');
          });
          return [...new Set(problems)].slice(0, 20);
        });
      }
      if (requested.checks?.visual && !profile) {
        const image = await visual();
        result.visual = { sha256: image.sha256, bytes: image.bytes };
      }
      if (requested.checks?.performance) {
        result.performance = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          return nav
            ? {
                loadMs: Math.round(nav.duration),
                domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
              }
            : null;
        });
      }
      return result;
    },
    visual,
    async step(raw, recovery) {
      const { action, value } = parseStep(raw);
      if (action === 'click') {
        const exact = control(value);
        const target = recovery ? await resolveAction(page, exact, value, false, recovery) : await uniqueControl(exact);
        if (mobile) {
          await target.focus();
          return target.press('Enter');
        }
        return target.click();
      }
      if (action === 'fill') {
        const [label, ...parts] = value.split(' = ');
        const exact = page.getByLabel(label, { exact: true });
        const input = recovery ? await resolveAction(page, exact, label, true, recovery) : exact;
        if (await input.evaluate((el) => el.type === 'password' || el.autocomplete === 'one-time-code'))
          throw Error('Complete sign-in in the runner browser.');
        return input.fill(parts.join(' = '));
      }
      if (action === 'upload') {
        const [label, ...parts] = value.split(' = ');
        const input = page.getByLabel(label, { exact: true });
        if ((await input.getAttribute('type')) !== 'file') throw Error(`${label} is not a file input`);
        return input.setInputFiles(await safeFixture(parts.join(' = ')));
      }
      if (action === 'api') {
        if (!testOptions.checks?.api)
          throw Error('Enable read-only API assertions in Test conditions first.');
        const [method, path] = value.split(/\s+/, 2);
        if (method !== 'GET') throw Error('Only read-only API GET checks are supported.');
        const endpoint = new URL(path, page.url());
        if (endpoint.origin !== new URL(app.path).origin)
          throw Error('API checks must remain on the application origin.');
        if (testOptions.network === 'offline') throw Error('Network is offline for this test condition.');
        if (testOptions.network === 'slow3g') await new Promise((resolve) => setTimeout(resolve, 400));
        lastResponse = await page.request.get(endpoint.href, { timeout: 12000, maxRedirects: 0 });
        return;
      }
      if (action === 'status') {
        if (!lastResponse) throw Error('Run an api GET step before status.');
        if (lastResponse.status() !== Number(value))
          throw Error(`Expected HTTP ${value}, received ${lastResponse.status()}`);
        return;
      }
      if (action === 'reload') return page.reload({ waitUntil: 'domcontentloaded' });
      if (action === 'see') return page.getByText(value).filter({ visible: true }).first().waitFor();
      if (action === 'absent')
        return page.getByText(value).filter({ visible: true }).first().waitFor({ state: 'hidden' });
      if (action === 'available') {
        const target = await uniqueControl(control(value));
        if (!(await target.isEnabled())) throw new Error(`${value} is unavailable`);
        return;
      }
      if (action === 'ocr') {
        if (!(await ocrText(await screenshot())).includes(value))
          throw new Error(`OCR did not find ${value}`);
        return;
      }
      const template = Object.hasOwn(app.templates || {}, value) && app.templates[value];
      if (!template) throw new Error(`No template named ${value}`);
      const found = await matchTemplate(await screenshot(), template);
      if (!found) throw new Error(`Template ${value} was not found`);
      if (action === 'click-image')
        await page.mouse.click(found.x + found.width / 2, found.y + found.height / 2);
    },
    async close() {
      await runtime.close();
    },
  };
}

async function nativeSession(app, { mobile, profile }) {
  const agentInfo = nativeCommand(app);
  const agent = new JsonLineAgent(agentInfo.command, agentInfo.args);
  try {
    await agent.call({ op: 'launch', path: resolve(app.path), backend: app.backend });
    if (profile) await verifyNativeAuthentication(await agent.call({ op: 'snapshot' }), app, profile);
  } catch (error) {
    await agent.close();
    throw error;
  }
  async function capture(work) {
    const root =
      app.kind === 'windows' && process.env.QA_BUDDY_DESKTOP_ARTIFACTS
        ? resolve(process.env.QA_BUDDY_DESKTOP_ARTIFACTS)
        : tmpdir();
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'qa-buddy-native-'));
    const path = join(dir, 'screen.png');
    try {
      await agent.call({ op: 'screenshot', path });
      return await work(await readFile(path), path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const screenshot = () => capture((bytes) => bytes);
  return {
    verifyIdentity: async () =>
      verifyNativeAuthentication(await agent.call({ op: 'snapshot' }), app, profile),
    async snapshot() {
      const response = await agent.call({ op: 'snapshot' });
      if (app.kind === 'windows') {
        const controls = (response.controls || []).slice(0, 200).map((c) => ({
          name: String(c.name || '').trim(),
          role: c.role || 'text',
          controlType: c.controlType,
          automationId: c.automationId,
          enabled: c.enabled,
          selector: c.selector,
        }));
        return {
          text: nameOf(response.text).slice(0, 16000),
          controls,
          backend: response.backend,
          truncated: response.truncated,
          windowIdentity: response.windowIdentity,
        };
      }
      return {
        truncated: response.truncated,
        text: nameOf(response.text).slice(0, 16000),
        controls: Array.isArray(response.controls)
          ? response.controls
              .map((c) => ({ role: c.role || 'text', name: nameOf(c.name) }))
              .filter((c) => c.name)
          : [],
      };
    },
    screenshot,
    async step(raw) {
      const { action, value } = parseStep(raw);
      if (action === 'reload') throw new Error('reload is only supported for web and Electron sessions');
      if (action === 'click' || action === 'available') {
        const state = await this.snapshot();
        if (app.kind === 'windows' && state.backend) {
          const matches = state.controls.filter((c) =>
            value.startsWith('@id:') ? c.automationId && '@id:' + c.automationId === value : c.name === value,
          );
          if (matches.length !== 1 || !matches[0].enabled || !matches[0].selector)
            throw Error('Control missing, disabled or ambiguous. Inspect the Windows controls.');
          if (action === 'click') await agent.call({ op: 'click', name: value });
          return;
        }
        const current = exact(state.controls, value, ['button', 'text']);
        if (!current) throw new Error(`Control not found: ${value}`);
        if (action === 'click')
          await agent.call(mobile ? { op: 'enter', name: value } : { op: 'click', name: value });
        return;
      }
      if (action === 'fill') {
        const [name, ...parts] = value.split(' = ');
        return agent.call({ op: 'fill', name, value: parts.join(' = ') });
      }
      if (action === 'see' || action === 'absent') {
        const state = await this.snapshot();
        const found = state.text.includes(value) || state.controls.some((c) => c.name.includes(value));
        if (action === 'see' && !found) throw new Error(`Text not found: ${value}`);
        if (action === 'absent' && found) throw new Error(`Text is present: ${value}`);
        return;
      }
      if (action === 'ocr') {
        if (!(await ocrText(await screenshot())).includes(value))
          throw new Error(`OCR did not find ${value}`);
        return;
      }
      const template = Object.hasOwn(app.templates || {}, value) && app.templates[value];
      if (!template) throw new Error(`No template named ${value}`);
      return capture(async (bytes, path) => {
        const found = await matchTemplate(bytes, template);
        if (!found) throw new Error(`Template ${value} was not found`);
        if (action === 'click-image')
          await agent.call({
            op: 'point',
            path,
            x: Math.round(found.x + found.width / 2),
            y: Math.round(found.y + found.height / 2),
          });
      });
    },
    close: () => agent.close(),
  };
}

/** Open one isolated desktop session. Native agents may only control an app they launch. */
export async function openSession(
  app,
  {
    mobile = false,
    execution = 'unattended',
    profile,
    verify = false,
    onChallenge,
    mfa = false,
    testOptions = {},
  } = {},
) {
  if (!app || !validKinds.has(app.kind)) throw new Error('app.kind must be web, electron, windows or macos');
  if (typeof app.path !== 'string' || !app.path) throw new Error('app.path is required');
  if (!['unattended', 'visible', 'supervised'].includes(execution))
    throw new Error('execution must be unattended, visible or supervised');
  const requested = testOptions || {};
  const hasWebOnlyOption =
    (requested.browser && requested.browser !== 'chromium') ||
    (requested.network && requested.network !== 'none') ||
    requested.locale ||
    requested.timezone ||
    Object.values(requested.checks || {}).some(Boolean);
  if (!['web', 'electron'].includes(app.kind) && hasWebOnlyOption)
    throw new Error(
      'Browser, network, locale and evidence options are only available for web and Electron targets.',
    );
  if (app.kind === 'electron' && requested.browser && requested.browser !== 'chromium')
    throw new Error('Electron uses its bundled Chromium engine.');
  const driver = await (['web', 'electron'].includes(app.kind)
    ? webSession(app, { mobile, execution, profile, verify, onChallenge, mfa, testOptions })
    : nativeSession(app, { mobile, profile }));
  if (!profile) return driver;
  const guarded = async (action) => {
    await driver.verifyIdentity();
    try {
      return await action();
    } finally {
      await driver.verifyIdentity();
    }
  };
  return {
    snapshot: () => guarded(() => driver.snapshot()),
    ...(driver.inspectDecision
      ? {
          inspectDecision: async (step) => {
            const point = await guarded(() => driver.inspectDecision(step));
            return point && { ...point, perform: (index) => guarded(() => point.perform(index)) };
          },
        }
      : {}),
    step: (raw, recovery) => guarded(() => driver.step(raw, recovery)),
    checkLayout: () => guarded(() => driver.checkLayout?.()),
    quality: (options) => guarded(() => driver.quality?.(options)),
    visual: async () => {
      throw Error('Visual capture is disabled for authenticated sessions.');
    },
    screenshot: async () => {
      throw Error('Screenshots disabled for authenticated sessions.');
    },
    close: () => driver.close(),
  };
}
