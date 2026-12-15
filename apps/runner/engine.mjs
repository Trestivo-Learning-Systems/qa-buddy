import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import playwright from 'playwright';
import { matchTemplate, ocrText } from './visual.mjs';
import {
  AuthenticationRequired,
  captureInteractive,
  prepareAuthentication,
  signIn,
  verifyElectronAuthentication,
  verifyNativeAuthentication,
} from './auth.mjs';

const { chromium, _electron: electron } = playwright;

const validKinds = new Set(['web', 'electron', 'windows', 'macos']);
const nameOf = (value) =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
const exact = (controls, name, roles) =>
  controls.find((control) => roles.includes(control.role) && control.name === name);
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
  const action = step.match(/^(click-image|available|click|fill|reload|see|absent|ocr|image)\b/);
  if (!action) throw new Error(`Unsupported desktop step: ${step}`);
  return { action: action[1], value: step.slice(action[0].length).trim() };
}

async function webSession(app, { mobile, execution, profile, verify, onChallenge, mfa }) {
  const isElectron = app.kind === 'electron';
  const authentication = isElectron
    ? null
    : await prepareAuthentication(app, profile, verify === true, mfa === true);
  const interactive =
    ['interactive', 'password'].includes(authentication?.profile?.method) &&
    (authentication?.profile?.mfa || authentication?.profile?.method === 'interactive') &&
    verify === true;
  let runtime;
  let context;
  try {
    runtime = isElectron
      ? await electron.launch({ executablePath: app.path, args: app.args || [], env: safeChildEnv() })
      : await chromium.launch({
          headless: interactive ? false : execution !== 'visible',
          env: safeChildEnv(),
        });
    context = isElectron
      ? null
      : await runtime.newContext({
          ...authentication.context,
          serviceWorkers: 'block',
          viewport: { width: mobile ? 360 : 1366, height: 800 },
        });
  } catch (error) {
    await runtime?.close().catch(() => {});
    throw error;
  }
  let page;
  try {
    page = isElectron ? await runtime.firstWindow({ timeout: 15000 }) : await context.newPage();
    if (isElectron && mobile) await page.setViewportSize({ width: 360, height: 800 });
    if (!isElectron) {
      const target = new URL(app.path);
      if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Web targets must use HTTP(S).');
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!authentication.origins.has(url.origin)) return route.abort();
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
      const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 12000 });
      if (!response?.ok()) {
        if (authentication.profile && [401, 403].includes(response?.status()))
          throw new AuthenticationRequired('Authentication is required before this campaign can run.');
        throw new Error(`Target unavailable (${response?.status() || 'no response'})`);
      }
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
    await runtime.close().catch(() => {});
    throw error;
  }

  page.setDefaultTimeout(4000);
  const screenshot = () => page.screenshot({ type: 'png', scale: 'css' });
  const snapshot = async () => ({
    text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim().slice(0, 16000),
    controls: await browserControls(page),
  });
  const control = (name) =>
    page
      .getByRole('button', { name, exact: true })
      .or(page.getByRole('link', { name, exact: true }))
      .first();
  return {
    verifyIdentity: () =>
      isElectron ? verifyElectronAuthentication(page, app, profile) : authentication.verify(page),
    snapshot,
    screenshot,
    async checkLayout() {
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
        throw new Error('Horizontal overflow');
    },
    async step(raw) {
      const { action, value } = parseStep(raw);
      if (action === 'click') {
        const target = control(value);
        if (mobile) {
          await target.focus();
          return target.press('Enter');
        }
        return target.click();
      }
      if (action === 'fill') {
        const [label, ...parts] = value.split(' = ');
        const input = page.getByLabel(label, { exact: true });
        if (await input.evaluate((el) => el.type === 'password' || el.autocomplete === 'one-time-code'))
          throw Error('Complete sign-in in the runner browser.');
        return input.fill(parts.join(' = '));
      }
      if (action === 'reload') return page.reload({ waitUntil: 'domcontentloaded' });
      if (action === 'see') return page.getByText(value).filter({ visible: true }).first().waitFor();
      if (action === 'absent')
        return page.getByText(value).filter({ visible: true }).first().waitFor({ state: 'hidden' });
      if (action === 'available') {
        const target = control(value);
        await target.waitFor();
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
    await agent.call({ op: 'launch', path: resolve(app.path) });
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
      return {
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
  { mobile = false, execution = 'unattended', profile, verify = false, onChallenge, mfa = false } = {},
) {
  if (!app || !validKinds.has(app.kind)) throw new Error('app.kind must be web, electron, windows or macos');
  if (typeof app.path !== 'string' || !app.path) throw new Error('app.path is required');
  if (!['unattended', 'visible', 'supervised'].includes(execution))
    throw new Error('execution must be unattended, visible or supervised');
  const driver = await (['web', 'electron'].includes(app.kind)
    ? webSession(app, { mobile, execution, profile, verify, onChallenge, mfa })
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
    step: (raw) => guarded(() => driver.step(raw)),
    checkLayout: () => guarded(() => driver.checkLayout?.()),
    screenshot: async () => {
      throw Error('Screenshots disabled for authenticated sessions.');
    },
    close: () => driver.close(),
  };
}
