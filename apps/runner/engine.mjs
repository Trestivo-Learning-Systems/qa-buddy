import { decisionFor } from './decisions.mjs';
import { exitSpec, validStep, windowsAction } from './step-syntax.mjs';
import { resolveAction } from './healing.mjs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { matchTemplate, ocrText } from './visual.mjs';
import {
  AuthenticationRequired,
  windowsIdentityMessage,
  windowsDestinationMessage, confirmedShortcut, shortcutEvidence, shortcutMessage,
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
        !/(?:^ELECTRON_RUN_AS_NODE|^NODE_OPTIONS|^PACK_|^QA_BUDDY_WINDOWS_|API[_-]?KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL|AWS_|AZURE_|OPENAI_|ANTHROPIC_|GEMINI_)/i.test(
          key,
        ),
    ),
  );

export class JsonLineAgent {
  constructor(command, args = [], { kind, backend, timeout = 25000 } = {}) {
    this.windows = kind === 'windows';
    this.backend = this.windows ? (backend === 'uia2' ? 'uia2' : 'uia3') : 'native';
    this.timeout = timeout;
    this.sequence = 0;
    this.pending = [];
    this.buffer = '';
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], env: safeChildEnv() });
    this.child.stdin.on('error', () => this.fail('Agent input closed'));
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('error', () => this.fail('Agent output closed'));
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      while (!this.failure) {
        const end = this.buffer.indexOf('\n');
        if ((end < 0 ? this.buffer.length : end) > 2 * 1024 * 1024) return this.fail('Oversized response');
        if (end < 0) return;
        const line = this.buffer.slice(0, end).trim();
        this.buffer = this.buffer.slice(end + 1);
        if (!line) continue;
        const next = this.pending[0];
        if (!next) return this.fail('Unsolicited response');
        let response, rejectedShortcut = false;
        try {
          response = JSON.parse(line);
        } catch {
          return this.fail('Native agent returned invalid JSON');
        }
        if (typeof response?.ok !== 'boolean' || (!response.ok && typeof response.error !== 'string'))
          return this.fail('Invalid response envelope');
        if (this.windows) {
          if (response.requestId !== next.id || response.op !== next.op)
            return this.fail('Mismatched response. Check the Windows runner and agent versions');
          // The request is aligned, but an unverified window set cannot authorize
          // a step. Keep the process available for explicit read-only recovery.
          if (next.op === 'inspect' && response.ok &&
              (!Number.isInteger(response.candidates) || response.candidates < 1 || response.candidates > 12 ||
               ((response.shortcutFocus != null || response.shortcutMatch != null) &&
                (response.candidates !== (this.selection?.count ?? 1) ||
                 (this.selection && response.windowToken !== this.selection.token) ||
                 (this.inspectedWindow && response.candidates !== this.inspectedWindow.count))))) {
            response = { ok: false, error: 'Incomplete Windows response. Inspect the window again.' };
          }
          if (
            response.ok &&
            (!validWindowsResponse(next.op, response, this.selection, this.inspectedWindow, this.shortcutSource) ||
              ((response.controls || /^(scope|state)\./.test(next.op) || ['requestExit', 'observeExit', 'identity', 'taskFill', 'taskClick', 'navigate', 'exploreShortcut', 'ownedShortcut', 'lookup', 'exactName', 'exactButtonText', 'exactTabSelection', 'contains', 'shortcut', 'submit', 'activate-fill', 'windows', 'selectWindow'].includes(next.op)) && response.backend !== this.backend))
          ) {
            // A contradictory result invalidates the destination, but the aligned
            // agent can still enumerate windows for explicit inspection.
            if (next.op !== 'exploreShortcut' || response.backend !== this.backend)
              return this.fail('Incomplete Windows response');
            this.selection = undefined;
            rejectedShortcut = true;
            response = { ok: false, cleanup: response.cleanup };
          }
          this.inspectedWindow = next.op === 'inspect' && response.ok
            ? { token: response.windowToken, count: response.candidates,
                destinationStamp: response.verifiesDestinationInput === true ? response.shortcutStamp : undefined }
            : undefined;
          // Video frames preserve the observed source without extending scoped action authority.
          if (next.op !== 'screenshot')
            this.shortcutSource = response.ok && ['inspect', 'snapshot', 'discover', 'launch'].includes(next.op) &&
              response.pending === false ? { token: response.windowToken, count: response.candidates } : undefined;
          // A selection survives reads. Scoped actions still require an immediate inspection.
          if (next.op === 'windows' || next.op === 'selectWindow' ||
              (next.op === 'exploreShortcut' && response.ok)) this.selection = undefined;
          if (response.ok && (next.op === 'selectWindow' ||
              (next.op === 'discover' && response.controls && response.candidates > 1) ||
              (response.selected === true && (['navigate', 'exploreShortcut', 'ownedShortcut'].includes(next.op) ||
                (next.op === 'shortcut' && response.shortcutEvidence != null)))))
            this.selection = { token: response.windowToken, count: response.candidates };
          if (Number.isSafeInteger(response.candidates)) this.candidates = response.candidates;
        }
        this.pending.shift();
        clearTimeout(next.timer);
        if (response.ok) {
          this.lastSuccess = next.op + ' #' + next.id;
          next.resolve(response);
        } else {
          const detail = this.windows && windowsIdentityMessage(response.identityReason);
          const status = this.windows && ['submit', 'shortcut', 'exploreShortcut', 'ownedShortcut'].includes(next.op)
            ? windowsDestinationMessage(response.destinationStatus) : undefined;
          const message = detail ? detail + ' (' + response.identityReason + ')' : 'Outcome unknown.';
          const shortcut = this.windows && (next.op === 'exploreShortcut' ||
            (next.op === 'inspect' && response.shortcutEvidence != null));
          const evidence = shortcut && shortcutEvidence(response.shortcutEvidence);
          const reason = shortcut ? (rejectedShortcut ? 'Incomplete Windows response. ' : '') +
            shortcutMessage(evidence) + ' Inspect before continuing.' : status || detail
            ? [status, message, 'Inspect the result before retrying.'].filter(Boolean).join(' ')
            : response.error;
          const error = Error(this.windows
            ? this.describe(reason, next, response.cleanup, response.focusRequired)
            : response.error || 'Native agent failed');
          if (evidence && evidence.reason !== 'verified') error.shortcutEvidence = evidence;
          if (detail) error.identityReason = response.identityReason;
          if (status) error.destinationStatus = response.destinationStatus;
          if (this.windows && response.focusRequired === true) error.focusRequired = true;
          next.reject(error);
        }
      }
    });
    this.child.once('error', () => this.fail('Native agent could not start'));
    this.child.once('close', () => this.fail('Native agent exited'));
  }
  describe(reason, request, cleanup, focusRequired) {
    const status = ['active', 'closed', 'none', 'unverified'].includes(cleanup) ? cleanup : 'unverified';
    return (
      reason +
      ' [' +
      this.backend +
      ' · ' +
      (request?.op || 'idle') +
      ' #' +
      (request?.id ?? this.sequence) +
      ' · ' +
      (Date.now() - (request?.start ?? Date.now())) +
      ' ms · last successful operation ' + (this.lastSuccess || 'none') +
      (focusRequired ? ' · focus required' : '') +
      ' · candidates ' +
      (this.candidates ?? 'unknown') +
      ' · cleanup ' +
      status +
      ']'
    );
  }
  fail(reason) {
    if (this.failure) return;
    this.failure = Error(this.describe(reason, this.pending[0]));
    this.buffer = '';
    for (const request of this.pending.splice(0)) {
      clearTimeout(request.timer);
      request.reject(this.failure);
    }
    this.child.kill();
  }
  call(message, timeout = this.timeout) {
    if (this.failure) return Promise.reject(this.failure);
    // Older agents ignore unknown fields. Never send owned replay as an
    // ordinary shortcut, even when the caller uses the original parser shape.
    if (this.windows && message.op === 'shortcut' && message.allowOwnedWindow === true) {
      const { name, expected } = message;
      message = { op: 'ownedShortcut', name, expected };
    }
    if (this.windows && message.op === 'exploreShortcut' && message.destinationInput != null &&
        (this.pending.length || !message.value || message.value !== this.inspectedWindow?.destinationStamp))
      return Promise.reject(Error('Destination verification requires a fresh inspection with an updated Windows agent.'));
    // Older agents can interpret a scoped path as a literal visible label.
    if (this.windows && (
      (['lookup', 'navigate', 'taskClick', 'taskFill', 'click', 'fill', 'activate-fill', 'submit'].includes(message.op) &&
        message.name?.trimStart().startsWith('@scope:')) ||
      (['submit', 'shortcut', 'exploreShortcut', 'ownedShortcut'].includes(message.op) &&
        message.expected?.trimStart().startsWith('@scope:'))
    )) return Promise.reject(Error('Unsupported scoped Windows target.'));
    if (this.windows && /^(scope|state)\./.test(message.op)) {
      const { token, count } = this.inspectedWindow ?? {};
      if (this.pending.length || !token || !Number.isInteger(count) || count < 1 || count > 12 ||
          ((count > 1 || this.selection?.token) && token !== this.selection?.token))
        return Promise.reject(Error('Incomplete Windows response. Inspect the approved window before a scoped action.'));
    }
    if (!this.child.stdin.writable) return Promise.reject(Error('Native agent is not running'));
    const id = ++this.sequence;
    const line = JSON.stringify(this.windows ? { ...message, requestId: id } : message);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('Native agent timed out'), message.op === 'requestExit' ? timeout : Math.min(timeout, this.timeout));
      this.pending.push({ id, op: message.op, start: Date.now(), timer, resolve, reject });
      this.child.stdin.write(line + '\n');
    });
  }
  async exploreShortcut(command) {
    // A video frame between inspection and dispatch invalidates the last
    // inspection. Refresh the proof without replacing the operator's stamp.
    if (command.destinationInput != null && !this.inspectedWindow)
      await this.call({ op: 'inspect' });
    return this.call({ ...command, op: 'exploreShortcut' });
  }
  async close() {
    try {
      if (this.pending.length) this.fail('Native operation cancelled');
      const response = await this.call({ op: 'close' });
      if (this.failure) throw this.failure;
      return response;
    } finally {
      this.child.kill();
    }
  }
}

function validWindowsResponse(op, response, selection, inspectedWindow, shortcutSource) {
  const selectedWindow = selection?.token;
  if (op === 'launchExit') op = 'launch';
  if (op === 'requestExit' || op === 'observeExit')
    return /^\d+$/.test(response.windowToken) && typeof response.windowToken === 'string' &&
      typeof response.matched === 'boolean' && response.pending === false && response.cleanup === 'active' &&
      response.candidates === 1 && (op === 'observeExit' || response.matched);
  const approved = response.candidates === 1 || (selectedWindow && response.selected === true &&
    response.windowToken === selectedWindow && Number.isInteger(response.candidates) &&
    response.candidates > 1 && response.candidates <= 12);
  if (/^(scope|state)\./.test(op)) {
    if (!approved || !inspectedWindow || response.candidates !== inspectedWindow.count ||
        response.windowToken !== inspectedWindow.token || response.pending === true ||
        (response.candidates === 1 && response.selected !== undefined && response.selected !== false)) return false;
    if (op.startsWith('state.')) return response.matched === true;
    return op === 'scope.click' || op === 'scope.fill' ||
      (['scope.exactName', 'scope.exactButtonText', 'scope.exactTabSelection'].includes(op) &&
        typeof response.matched === 'boolean');
  }
  if (op === 'windows') return Array.isArray(response.choices) && response.choices.length > 0 &&
    response.choices.length <= 12 && response.choices.length === response.candidates &&
    response.choices.every(c => Number.isSafeInteger(c?.number) && c.number > 0 && typeof c.active === 'boolean') &&
    new Set(response.choices.map(c => c.number)).size === response.candidates &&
    response.choices.filter(c => c.active).length <= 1;
  if (op === 'selectWindow') return typeof response.windowToken === 'string' && /^\d+$/.test(response.windowToken) &&
    Number.isInteger(response.candidates) && response.candidates >= 1 && response.candidates <= 12;
  if (op === 'close') return ['closed', 'none'].includes(response.cleanup);
  if (op === 'lookup') {
    const info = response.detail;
    return typeof info?.controlType === 'string' && typeof info.enabled === 'boolean' &&
      (info.panelPresent == null || typeof info.panelPresent === 'boolean') &&
      (info.name == null || (typeof info.name === 'string' && info.name.length <= 180)) &&
      Array.isArray(info.patterns) && info.patterns.length <= 64 &&
      info.patterns.every((p) => typeof p === 'string' && p.length <= 128);
  }
  if (op === 'contains' || op === 'exactName') return typeof response.matched === 'boolean';
  if (op === 'exactButtonText' || op === 'exactTabSelection')
    return approved && typeof response.matched === 'boolean';
  if (op === 'navigate' && response.selected === true)
    return response.candidates === 2 && typeof response.windowToken === 'string' && /^\d+$/.test(response.windowToken);
  const allowOwnedWindow = op === 'ownedShortcut';
  if (op === 'exploreShortcut' || allowOwnedWindow || (op === 'shortcut' && response.shortcutEvidence != null)) {
    if (response.pending === true) return false;
    // Keep a legacy agent alive for read-only inspection. Its response is
    // transport-compatible but cannot confirm a step.
    if (op === 'exploreShortcut' && response.shortcutEvidence == null)
      return response.candidates === 1 && !response.selected && response.matched === true &&
        Number.isSafeInteger(response.scans) && response.scans >= 2 && response.scans <= 150;
    const owned = (op === 'exploreShortcut' || allowOwnedWindow) &&
      [selection, shortcutSource].every(source => !source ||
        (source.count === 1 && source.token !== response.windowToken)) &&
      response.candidates === 2 && response.selected === true &&
      response.shortcutEvidence?.foreground === 'sameProcess';
    return confirmedShortcut(response) && (owned || (!allowOwnedWindow && response.candidates === 1 && !response.selected));
  }
  if (op === 'shortcut' || op === 'submit') return response.matched === true && approved;
  if (op === 'identity') return typeof response.matched === 'boolean' && approved &&
      (response.identityReason == null || (response.matched
        ? ['matched', 'ownerMatched', 'chainMatched'].includes(response.identityReason)
        : !!windowsIdentityMessage(response.identityReason))) &&
      typeof response.windowToken === 'string' && /^\d+$/.test(response.windowToken);
  if (response.pending === true)
    return (
      ['launch', 'discover'].includes(op) &&
      (response.choices == null ||
        (Array.isArray(response.choices) &&
          response.choices.length <= 12 &&
          response.choices.every(
            (c) => Number.isSafeInteger(c?.number) && c.number > 0 && typeof c.active === 'boolean',
          )))
    );
  if (!['launch', 'discover', 'snapshot', 'inspect'].includes(op)) return true;
  return (
    response.pending === false &&
    ['uia2', 'uia3'].includes(response.backend) &&
    typeof response.text === 'string' &&
    /^[\da-f]{64}$/i.test(response.windowIdentity) &&
    /^\d+$/.test(response.windowToken) &&
    Array.isArray(response.controls) &&
    response.controls.length <= 200 &&
    (response.verifiesDestinationInput == null || typeof response.verifiesDestinationInput === 'boolean') &&
    (response.editsComplete == null || typeof response.editsComplete === 'boolean') &&
    (response.extraEdits == null ||
      (op === 'inspect' && response.editsComplete === false && Array.isArray(response.extraEdits) &&
        response.extraEdits.length > 0 && response.extraEdits.length <= 256 &&
        response.extraEdits.every(c => typeof c?.name === 'string' && c.name.length <= 180 &&
          typeof c.automationId === 'string' && c.automationId.length <= 180 && typeof c.enabled === 'boolean'))) &&
    (response.navigationHints == null ||
      (op === 'inspect' && Array.isArray(response.navigationHints) && response.navigationHints.length <= 64 &&
        response.navigationHints.every(c => c?.role === 'text' && !c.selector && c.automationId?.length <= 120 &&
          (!c.enabled || c.controlType === 'NavigationHint')))) &&
    (response.navigation == null ||
      (op === 'inspect' && Array.isArray(response.navigation) && response.navigation.length <= 512 &&
        /^[a-f0-9]{64}$/i.test(response.navigationStamp))) &&
    [...response.controls, ...(response.navigation || []), ...(response.navigationHints || [])].every(
      (c) =>
        typeof c?.name === 'string' &&
        typeof c.automationId === 'string' &&
        ['text', 'button', 'input'].includes(c.role) &&
        typeof c.enabled === 'boolean' &&
        (c.selector == null || typeof c.selector === 'string'),
    )
  );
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
  const agent = new JsonLineAgent(command, args, app);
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

const browserControlSelector =
  'button,a,input,textarea,select,[role="button"],[role="textbox"],[role="menuitem"],[role="tab"],[role="link"],[role="treeitem"]';

async function browserControls(page) {
  return page.locator(browserControlSelector).evaluateAll((elements) =>
    elements
      .filter((element) => {
        const style = getComputedStyle(element);
        return style.visibility !== 'hidden' && style.display !== 'none' && element.getClientRects().length;
      })
      .slice(0, 121)
      .map((element) => ({
        enabled: !element.matches(':disabled,[aria-disabled="true"]'),
        ...(element.matches(
          '[role="menuitem"],[role="tab"],[role="link"],[role="treeitem"],a[href],[aria-haspopup="menu"]',
        )
          ? { controlType: element.getAttribute('role') || (element.matches('a[href]') ? 'link' : 'menu') }
          : {}),
        // Never include field values in discovery: they may contain credentials.
        name: (
          element.getAttribute('aria-label') ||
          (element.matches('select') && element.labels?.[0]?.contains(element)
            ? [...element.labels[0].childNodes]
                .filter((node) => !node.contains(element))
                .map((node) => node.textContent)
                .join(' ')
            : element.labels?.[0]?.textContent) ||
          (element.matches('select') ? '' : element.textContent) ||
          element.getAttribute('placeholder') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim(),
        role: element.matches('input,textarea,select,[role="textbox"]')
          ? 'input'
          : element.matches(
                'button,a[href],[role="button"],[role="menuitem"],[role="tab"],[role="link"],[role="treeitem"]',
              )
            ? 'button'
            : 'text',
      })),
  );
}
function parseStep(step) {
  const action = step.match(
    /^(select-item|set-check|set-radio|exact-name|exact-button-text|exact-tab-selection|click-image|available|click|fill|upload|reload|see|absent|ocr|image|api|status|json)\b/,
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
  const snapshot = async () => {
    const visible = await browserControls(page);
    return {
      text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim().slice(0, 16000),
      controls: visible.slice(0, 120).filter(control => control.name),
      truncated: visible.length > 120,
      windowIdentity: createHash('sha256').update(page.url().split(/[?#]/)[0]).digest('hex'),
    };
  };
  const control = (name) =>
    page
      .getByRole('button', { name, exact: true })
      .or(page.getByRole('link', { name, exact: true }))
      .or(page.getByRole('menuitem', { name, exact: true }))
      .or(page.getByRole('tab', { name, exact: true }))
      .or(page.getByRole('treeitem', { name, exact: true }))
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
          if (!document.title.trim()) problems.push('Document has no title.');
          document.querySelectorAll('img').forEach((image) => {
            if (!image.hasAttribute('alt')) problems.push('Image missing alt text.');
          });
          document.querySelectorAll('iframe').forEach((frame) => {
            if (!frame.title.trim()) problems.push('Embedded frame has no title.');
          });
          document.querySelectorAll('button,[role="button"]').forEach((button) => {
            if (!(button.textContent || '').trim() && !button.getAttribute('aria-label') && !button.getAttribute('aria-labelledby'))
              problems.push('Button has no accessible name.');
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
        const exact = page
          .getByLabel(label, { exact: true })
          .or(page.getByRole('combobox', { name: label, exact: true }).and(page.locator('select')));
        const input = recovery ? await resolveAction(page, exact, label, true, recovery) : exact;
        if (await input.evaluate((el) => el.type === 'password' || el.autocomplete === 'one-time-code'))
          throw Error('Complete sign-in in the runner browser.');
        if (await input.evaluate((el) => el.localName === 'select')) {
          const label = parts.join(' = ');
          const matches = await input.evaluate(
            (el, name) => [...el.options].filter((o) => o.label === name).map((o) => !o.matches(':disabled')),
            label,
          );
          if (matches.length > 1) throw Error('Ambiguous selection. Inspect the available options.');
          if (!matches[0]) throw Error('Requested option is absent or disabled.');
          await input.selectOption({ label });
          return;
        }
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
      if (action === 'json') {
        if (!lastResponse) throw Error('Run an api GET step before a JSON assertion.');
        const marker = value.indexOf(' = ');
        const pointer = value.slice(0, marker);
        const expected = JSON.parse(value.slice(marker + 3));
        let body;
        try {
          body = await lastResponse.json();
        } catch {
          throw Error('The API response was not JSON.');
        }
        const actual = pointer
          .slice(1)
          .split('/')
          .reduce((current, segment) => {
            if (current == null || typeof current !== 'object' ||
                (Array.isArray(current) && !/^(0|[1-9]\d*)$/.test(segment)) || !Object.hasOwn(current, segment.replace(/~1/g, '/').replace(/~0/g, '~')))
              return undefined;
            return current[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
          }, body);
        if (actual === undefined || JSON.stringify(actual) !== JSON.stringify(expected))
          throw Error(`JSON value at ${pointer} did not match the approved expectation.`);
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

// A native identity provider may temporarily own the foreground. Never send
// actions to it or accept a marker until the original process has focus again.
export async function waitForWindowsIdentity(snapshot, verify, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  let previous;
  let readFailures = 0;
  while (performance.now() < deadline) {
    try {
      const view = await snapshot();
      if (view.candidates !== 1 || !view.windowToken)
        throw Error('Expected one owned Windows sign-in window.');
      await verify(view);
      if (performance.now() >= deadline) break;
      if (previous === view.windowToken) return;
      previous = view.windowToken;
    } catch (error) {
      // A splash HWND can disappear between enumeration and a UIA read.
      // Discard that result. A new snapshot must pass the agent's original
      // process, session, foreground and window-cookie checks from scratch.
      const transient = error.focusRequired ||
        /^(Active window changed\. )?Focus the approved window/.test(error.message) ||
        error.message.startsWith('Window ownership changed. Take a fresh snapshot.');
      // Some providers fail to read the accessibility tree while the native
      // window is being rebuilt. Retry only the read, never a submitted step.
      const rebuilding = error.message.startsWith('Windows automation failed. Check the interactive session and refresh.');
      if (rebuilding && ++readFailures > 3) throw error;
      if (!(error instanceof AuthenticationRequired) && !transient && !rebuilding) throw error;
      previous = undefined;
    }
    await new Promise((done) => setTimeout(done, Math.min(350, Math.max(0, deadline - performance.now()))));
  }
  throw new AuthenticationRequired('Windows sign-in timed out. Return to the launched app and verify the profile marker.');
}

export function windowsSnapshot(response) {
  const controls = (response.controls || []).slice(0, 200).map((c) => ({
    name: String(c.name || '').trim(),
    role: c.role || 'text',
    controlType: c.controlType,
    automationId: c.automationId,
    treeUnique: c.treeUnique === true,
    ...(c.expanded === true ? { expanded: true } : {}),
    ...(c.controlType === 'Custom' && c.collapsed === true ? { collapsed: true } : {}),
    ...(c.controlType === 'MenuItem' && c.menuBarItem === true ? { menuBarItem: true } : {}),
    uniqueShortcutName: c.uniqueShortcutName,
    uniqueShortcutId: c.uniqueShortcutId,
    sensitive: c.sensitive || c.isPassword ? true : c.sensitive === false ? false : undefined,
    directTarget: c.directTarget === true,
    fillReceipt: c.fillReceipt,
    enabled: c.enabled,
    selector: c.selector,
  }));
  return {
    text: nameOf(response.text).slice(0, 16000),
    controls,
    backend: response.backend,
    truncated: response.truncated || response.controls?.length > 200,
    windowIdentity: response.windowIdentity,
    windowPath: response.windowPath,
    sensitiveRoot: !!response.sensitiveRoot,
    windowToken: response.windowToken,
    partial: response.partial,
    coverageReasons: response.coverageReasons,
    navigation: response.navigation,
    navigationHints: response.navigationHints,
    editsComplete: response.editsComplete,
    extraEdits: response.extraEdits?.map(({ name, automationId, enabled }) =>
      ({ name, automationId, enabled, role: 'input', controlType: 'Edit' })),
    verifiesDestinationInput: response.verifiesDestinationInput === true,
    taskStamp: response.taskStamp,
    navigationStamp: response.navigationStamp,
    navigationExcluded: response.navigationExcluded,
    bindings: response.bindings,
    shortcutStamp: response.shortcutStamp,
    shortcutMatch: response.shortcutMatch,
    shortcutFocus: response.shortcutFocus,
    candidates: response.candidates,
    elapsedMs: response.elapsedMs,
  };
}

async function nativeSession(app, { mobile, profile, discovery, execution, exitStep, signal }) {
  const agentInfo = nativeCommand(app);
  const agent = new JsonLineAgent(agentInfo.command, agentInfo.args, app);
  const poll = app.kind === 'windows' && discovery === true && !profile;
  let probe;
  const identity = app.kind === 'windows' && profile && app.profiles?.find((p) =>
    p.id === profile && p.method === 'existing' && p.verifyText?.trim());
  const wait = identity && process.env.QA_BUDDY_WINDOWS_HANDOFF_MS;
  let coverage = 'No stable native window observed';
  const identify = async (pinned) => {
    signal?.throwIfAborted();
    const view = await agent.call({
      op: 'identity', marker: identity.verifyText, expired: identity.expiredText, pinned,
    });
    signal?.throwIfAborted();
    coverage = (view.partial ? 'Partial accessibility coverage' : 'Native window inspected') +
      (view.truncated ? ' including controls beyond the first 200' : '');
    return view;
  };
  let lastIdentityReason, verifiedToken;
  const requireMatch = (view) => {
    const detail = windowsIdentityMessage(view.identityReason);
    if (view.matched === true && !detail) {
      lastIdentityReason = undefined;
      verifiedToken = view.windowToken;
      return;
    }
    lastIdentityReason = detail ? view.identityReason : undefined;
    const error = new AuthenticationRequired(detail);
    if (detail) error.identityReason = lastIdentityReason;
    throw error;
  };
  try {
    if (wait && (!/^\d+$/.test(wait) || Number(wait) < 1000 || Number(wait) > 180000))
      throw Error('QA_BUDDY_WINDOWS_HANDOFF_MS must be 1000–180000 milliseconds.');
    // With a handoff the browser can take focus before native discovery even starts.
    signal?.throwIfAborted();
    await agent.call({ op: exitStep ? 'launchExit' : 'launch', path: resolve(app.path), backend: app.backend, poll: poll || !!wait });
    if (wait) {
      console.info('Windows sign-in · Complete the browser prompt, then focus the launched app. Waiting for the native identity marker.');
      await waitForWindowsIdentity(() => identify(false), requireMatch, Number(wait));
      console.info('Windows sign-in · Verified the native identity twice.');
    } else if (identity) requireMatch(await identify(true));
    else if (profile) await verifyNativeAuthentication(await agent.call({ op: 'snapshot' }), app, profile);
  } catch (error) {
    let closed;
    try {
      closed = await agent.close();
    } catch {
      // Keep the original authentication failure and report cleanup separately.
    }
    if (exitStep) error.exitCleanupConfirmed = closed?.cleanup === 'closed';
    if (wait && error.authRequired && lastIdentityReason) {
      error.identityReason = lastIdentityReason;
      error.message += ' ' + windowsIdentityMessage(lastIdentityReason);
    }
    if (wait && error.authRequired)
      console.warn('Windows sign-in stopped. ' + coverage +
        '. Check native focus and the exact visible UI Automation label. Cleanup ' + (closed?.cleanup || 'unverified') + '.');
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
  if (exitStep) {
    let consumed = false;
    const launchSignal = signal;
    return {
      async step(raw, { signal = launchSignal } = {}) {
        if (consumed || raw !== exitStep) throw Error('Only the approved exit is allowed.');
        consumed = true;
        signal?.throwIfAborted();
        const { name, seconds } = exitSpec(raw);
        const view = await identify(true);
        if (!verifiedToken || view.windowToken !== verifiedToken || view.candidates !== 1 ||
            view.partial !== false || view.selected || view.identityReason !== 'matched' || !view.matched)
          throw Error('Require a single directly verified signed-in window.');
        const timeoutMs = seconds * 1000;
        const deadline = performance.now() + timeoutMs;
        // The helper repeats identity checks before sending WM_CLOSE. Stop
        // that helper on disconnect even during its synchronous preflight.
        // Protected launches keep the application alive on helper shutdown.
        const cancelDispatch = () => agent.fail('Exit dispatch cancelled');
        signal?.throwIfAborted();
        signal?.addEventListener('abort', cancelDispatch, { once: true });
        let request;
        try {
          request = await agent.call({ op: 'requestExit', timeoutMs, name, expected: view.windowToken,
            exitControls: identity.exitControls,
            marker: identity.verifyText, expired: identity.expiredText, pinned: true }, timeoutMs);
        } finally {
          signal?.removeEventListener('abort', cancelDispatch);
        }
        signal?.throwIfAborted();
        if (request.windowToken !== view.windowToken) throw Error('Exit window changed.');
        let assertionRan = false;
        try {
          while (performance.now() < deadline) {
            signal?.throwIfAborted();
            const observation = await agent.call({ op: 'observeExit', expected: view.windowToken },
              Math.max(1, deadline - performance.now()));
            signal?.throwIfAborted();
            if (observation.windowToken !== view.windowToken) throw Error('Exit window changed.');
            if (performance.now() >= deadline) break;
            assertionRan = true;
            if (observation.matched) return { exited: true };
            await new Promise(done => setTimeout(done, Math.min(100, deadline - performance.now())));
          }
          throw Error('Exit timed out. Inspect the launched session.');
        } catch (error) {
          if (assertionRan) error.exitAssertionRan = true;
          throw error;
        }
      },
      async close() {
        consumed = true;
        const { cleanup } = await agent.close();
        return { cleanup };
      },
    };
  }
  const screenshot = () => capture((bytes) => bytes);
  return {
    ...(poll
      ? {
          async discover(choice) {
            // Keep the outbound channel free for Stop even while a UIA provider is hung.
            probe ??= agent.call({ op: 'discover', choice });
            const response = await Promise.race([probe, new Promise((resolve) => setTimeout(resolve, 250))]);
            if (!response) return { pending: true };
            probe = undefined;
            const { pending, choices, backend, elapsedMs, candidates } = response;
            return { pending, choices, backend, elapsedMs, candidates };
          },
        }
      : {}),
    ...(execution === 'supervised' && app.kind === 'windows' && (!profile || identity) ? {
      async windows() {
        const { choices } = await agent.call({ op: 'windows' });
        return choices.map(({ number, active }) => ({ number, active }));
      },
      async selectWindow(choice) {
        if (!Number.isSafeInteger(choice) || choice <= 0) throw Error('Choose an offered window.');
        const { windowToken, candidates } = await agent.call({ op: 'selectWindow', choice });
        // No titles, snapshots or control information until both pinned
        // identity checks pass on the same freshly selected handle.
        if (identity) {
          for (let i = 0; i < 2; i++) {
            if (i) await new Promise(resolve => setTimeout(resolve, 250));
            const view = await identify(true);
            requireMatch(view);
            if (view.windowToken !== windowToken) throw new AuthenticationRequired();
          }
        }
        return { windowToken, candidates };
      },
    } : {}),
    verifyIdentity: async (refresh = false) => identity
      ? requireMatch(await identify(!refresh))
      : verifyNativeAuthentication(await agent.call({ op: 'snapshot' }), app, profile),
    async snapshot(pinned = false) {
      const response = await agent.call({ op: pinned && app.kind === 'windows' ? 'inspect' : 'snapshot' });
      if (app.kind === 'windows') {
        return windowsSnapshot(response);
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
    ...(app.kind === 'windows' ? {
      async lookup(name, panel) {
        const { detail } = await agent.call({ op: 'lookup', name, expected: panel });
        return detail;
      },
    } : {}),
    async step(raw, verification) {
      if (exitSpec(raw)) throw Error('A dedicated reviewed exit session is required.');
      if (verification?.taskStamp != null) {
        if (app.kind !== 'windows' || execution !== 'supervised' || profile ||
            !/^[a-f0-9]{64}$/i.test(verification.taskStamp) || !/^(fill|click) /.test(raw))
          throw Error('Invalid supervised Windows task.');
        const { action, value } = parseStep(raw);
        const [name, ...parts] = action === 'fill' ? value.split(' = ') : [value];
        await agent.call({
          op: action === 'fill' ? 'taskFill' : 'taskClick', name,
          value: action === 'fill' ? parts.join(' = ') : undefined,
          expected: verification.taskStamp, marker: verification.receipt,
        });
        return;
      }
      if (app.kind === 'windows' && verification?.shortcutStamp) {
        const command = windowsAction(raw);
        if (profile || command?.op !== 'shortcut' || command.allowOwnedWindow || !/^[a-f0-9]{64}$/i.test(verification.shortcutStamp))
          throw Error('Invalid shortcut verification.');
        const result = await agent.exploreShortcut({ ...command,
          value: verification.shortcutStamp, marker: verification.binding, destinationInput: verification.destinationInput });
        return { matched: confirmedShortcut(result), candidates: result.candidates, scans: result.scans, scanMs: result.scanMs, windowToken: result.windowToken,
          shortcutEvidence: shortcutEvidence(result.shortcutEvidence) };
      }
      if (app.kind === 'windows' && verification?.navigationStamp) {
        if (!/^click [^|{}\r\n]+$/.test(raw) || !/^[a-f0-9]{64}$/i.test(verification.navigationStamp))
          throw Error('Invalid verified navigation step.');
        await agent.call({ op: 'navigate', name: raw.slice(6), expected: verification.navigationStamp });
        return;
      }
      if (app.kind === 'windows' && /^(shortcut|submit|activate-fill) /.test(raw)) {
        const command = windowsAction(raw);
        if (!command && raw.includes('@scope:'))
          throw Error('Unsupported scoped Windows target. Scoped paths require click, fill, a supported state action or an exact checkpoint.');
        if (!command) throw Error('Use activate-fill Label = value, shortcut F8 -> Panel or submit Button -> Results.');
        if (command.allowOwnedWindow && profile) throw Error('Owned shortcut replay requires a guest session.');
        const response = await agent.call(command);
        if (Number.isSafeInteger(response.scans) && Number.isSafeInteger(response.scanMs))
          return { scans: response.scans, scanMs: response.scanMs };
        return;
      }
      const { action, value } = parseStep(raw);
      if (app.kind === 'windows' && action === 'available' && value.startsWith('@scope:'))
        throw Error('Unsupported scoped Windows target.');
      if (['select-item', 'set-check', 'set-radio'].includes(action)) {
        if (app.kind !== 'windows' || !validStep(raw, app)) throw Error('Invalid Windows state operation.');
        const [name, desired] = value.split(' = ');
        await this.snapshot(true);
        await agent.call({ op: 'state.' + action, name, value: desired });
        return;
      }
      const scoped = app.kind === 'windows' && value?.startsWith('@scope:') &&
        (action === 'click' || action === 'fill' || action.startsWith('exact-'));
      if (scoped) {
        if (!validStep(raw, app)) throw Error('Invalid scoped Windows target.');
        if (action === 'click' || action === 'fill') {
          const [name, input, extra] = value.split(' = ');
          if (extra !== undefined) throw Error('Invalid scoped Windows target.');
          await this.snapshot(true);
          return agent.call({ op: 'scope.' + action, name, value: input });
        }
      }
      if (action === 'reload') throw new Error('reload is only supported for web and Electron sessions');
      if (action === 'click' || action === 'available') {
        const state = await this.snapshot(action === 'click');
        if (app.kind === 'windows' && state.backend) {
          if (state.truncated) {
            // Uniqueness must include controls that were omitted from the inventory.
            const info = await this.lookup(value);
            if (!info.enabled) throw Error('That Windows control is disabled.');
            if (action === 'click') await agent.call({ op: 'click', name: value });
            return;
          }
          const matches = state.controls.filter((c) =>
            value.startsWith('@id:') ? c.automationId && '@id:' + c.automationId === value : c.name === value,
          );
          if (matches.length !== 1 || !matches[0].enabled || !matches[0].selector)
            throw Error('Control missing, disabled or ambiguous. Inspect the Windows controls.');
          if (action === 'click')
            await agent.call({ op: 'click', name: value.startsWith('@id:') ? value : matches[0].selector });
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
      if (action.startsWith('exact-')) {
        const op = {
          'exact-name': 'exactName',
          'exact-button-text': 'exactButtonText',
          'exact-tab-selection': 'exactTabSelection',
        }[action];
        const [name, expected] = value.split(' = ');
        if (app.kind !== 'windows' || !validStep(raw, app)) throw Error('Invalid Windows checkpoint.');
        await this.snapshot(true);
        if (!(await agent.call({ op: scoped ? 'scope.' + op : op, name, value: expected })).matched)
          throw Error(action === 'exact-name' ? 'Exact Windows control name did not match.' : 'Exact Windows property did not match.');
        return;
      }
      if (action === 'see' || action === 'absent') {
        const state = await this.snapshot();
        const found = app.kind === 'windows' && state.truncated
          ? (await agent.call({ op: 'contains', name: value })).matched
          : state.text.includes(value) || state.controls.some((c) => c.name.includes(value));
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
    close: () =>
      agent
        .close()
        .then((r) => ({ cleanup: r.cleanup }))
        .catch((error) => {
          if (app.kind === 'windows') throw error;
        }),
  };
}

/** Open one isolated desktop session. Native agents may only control an app they launch. */
export async function openSession(
  app,
  {
    mobile = false,
    discovery = false,
    execution = 'unattended',
    exitStep,
    signal,
    profile,
    verify = false,
    onChallenge,
    mfa = false,
    testOptions = {},
    video = false,
  } = {},
) {
  if (!app || !validKinds.has(app.kind)) throw new Error('app.kind must be web, electron, windows or macos');
  if (exitStep !== undefined && (execution !== 'supervised' || app.kind !== 'windows' || !profile || mobile || discovery || verify || video ||
      !exitSpec(exitStep) || exitSpec(exitStep).target !== 'app:' + app.id ||
      !app.profiles?.some(p => p.id === profile && p.method === 'existing' && p.verifyText?.trim())))
    throw Error('A reviewed disposable Windows session and configured identity marker are required.');
  if (typeof app.path !== 'string' || !app.path) throw new Error('app.path is required');
  if (!['unattended', 'visible', 'supervised'].includes(execution))
    throw new Error('execution must be unattended, visible or supervised');
  if(video && (profile || verify)) throw Error('Video recording requires a guest session.');
  if(video && app.kind==='windows' && !process.env.QA_BUDDY_DESKTOP_ARTIFACTS)
    throw Error('Configure QA_BUDDY_DESKTOP_ARTIFACTS on the Windows runner to record video.');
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
    : nativeSession(app, { mobile, profile, discovery, execution, exitStep, signal }));
  if (exitStep) return driver;
  if(video){
    try {return await (await import('./video.mjs')).recordVideo(driver,app.kind,process.env,discovery)}
    catch(error){await driver.close();throw error}
  }
  if (!profile) return driver;
  const guarded = async (action, refresh = false, transition = false) => {
    if (app.kind === 'windows') {
      await driver.verifyIdentity(refresh);
      const result = await action();
      try {
        await driver.verifyIdentity(transition);
      } catch (error) {
        // The helper already acknowledged this step. Keep it in a paused
        // recording so the operator can inspect the result without replay.
        if (transition && error.focusRequired) error.stepApplied = true;
        if (transition && Number.isSafeInteger(result?.scans) && result.scans >= 2) {
          error.destinationStatus = 'observed';
          error.message = windowsDestinationMessage('observed') + ' ' + error.message;
        }
        throw error;
      }
      return result;
    }
    await driver.verifyIdentity();
    try {
      return await action();
    } finally {
      await driver.verifyIdentity();
    }
  };
  return {
    ...(driver.windows ? { windows: driver.windows, selectWindow: driver.selectWindow } : {}),
    snapshot: (pinned = false) => guarded(() => driver.snapshot(app.kind === 'windows'), !pinned),
    ...(driver.lookup ? { lookup: (name, panel) => guarded(() => driver.lookup(name, panel)) } : {}),
    ...(driver.inspectDecision
      ? {
          inspectDecision: async (step) => {
            const point = await guarded(() => driver.inspectDecision(step));
            return point && { ...point, perform: (index) => guarded(() => point.perform(index)) };
          },
        }
      : {}),
    step: (raw, recovery) => guarded(() => driver.step(raw, recovery), false, true),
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
