import { confirmedShortcut, shortcutEvidence, shortcutMessage } from '../runner/auth.mjs';
import { credentialCode, sensitiveIdentifier, sensitiveLabel, splitScenario, windowsAction } from '../runner/step-syntax.mjs';
import { question, resolveQuestion } from './clarification.mjs';
import { createHash } from 'node:crypto';
import { requireValid } from './http.mjs';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safe = (s) => typeof s === 'string' && s.length <= 180 && !/[|{}\x00-\x1f]/.test(s);
const risk =
  /delete|destroy|submit|pay|transfer|send|approve|confirm|purchase|remove|save|post|commit|apply|exit|close|sign out/i;

// Navigation labels are ordinary words. Match credential terms at word
// boundaries (including camel-case IDs) so Keyboard and Compass remain usable.
function sensitiveNavigationText(value) {
  const words = String(value ?? '').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.-]/g, ' ');
  const compact = words.replace(/\s/g, '');
  return credentialCode.test(words) || credentialCode.test(compact) ||
    /password|passphrase|passcode|token|secret|credential|(?:api|private|access)key/i.test(compact) ||
    /\botp|otp\b|\b(?:pass|key)\b/i.test(words);
}

function sensitiveControl(c) {
  return !!(c.sensitive || c.isPassword ||
    (c.role === 'button'
      ? sensitiveNavigationText(c.name) || sensitiveNavigationText(c.automationId) || sensitiveNavigationText(c.selector)
      : sensitiveLabel(c.name) || sensitiveIdentifier.test(c.automationId ?? '')));
}

function blockedWindow({ sensitiveRoot, windowPath }) {
  return sensitiveRoot || (Array.isArray(windowPath) && windowPath.some(sensitiveLabel));
}

function normalizedControls(controls, windows = false) {
  return controls.map((c) => {
    // Classify before dropping private labels. Never persist field names for review.
    // An unsupported name must never turn a named action into an anonymous icon.
    const sensitive = windows && (sensitiveControl(c) ||
      (c.role === 'button' && c.name != null && !safe(c.name)));
    const action = c.role === 'button' && !sensitive;
    const id = safe(c.automationId) ? c.automationId : '';
    const name = action && safe(c.name) ? c.name : '';
    const selector =
      action && safe(c.selector) && (c.selector === name || (id && c.selector === '@id:' + id))
        ? c.selector
        : '';
    return {
      ...(windows && c.treeUnique === true ? { treeUnique: true } : {}),
      ...(windows && (sensitive || c.sensitive === false) ? { sensitive } : {}),
      role: c.role,
      controlType: c.controlType || c.role,
      name,
      automationId: id,
      enabled: c.enabled === true,
      selector,
    };
  });
}

// Persist action labels and structural metadata only. Old agents without selector
// provenance can show evidence but cannot supply a reusable navigation identity.
export function screenOf({ controls, backend, truncated, windowIdentity, windowPath, sensitiveRoot, partial }, kind = 'windows') {
  truncated = truncated || controls.length > 200;
  if (kind !== 'windows') {
    controls = controls.map((c) => ({ ...c, enabled: c.enabled !== false, selector: c.name }));
    backend = kind;
  }
  const items = normalizedControls(controls.slice(0, 200), kind === 'windows');
  const provider = ['uia2', 'uia3', 'macos', 'electron', 'web'].includes(backend) ? backend : 'legacy';
  const windows = kind === 'windows';
  const context = windows ? [] : controls.filter((c) => c.role === 'text').map((c) => c.name);
  const structure = windows
    ? items.map((c) => [c.controlType, c.role, c.automationId, c.enabled, c.automationId ? '' : c.selector])
    : items;
  const hash = windows
    ? digest([provider, !!truncated, windowIdentity, structure, !!partial])
    : digest([provider, !!truncated, windowIdentity, context, items]);
  const blocked = windows && redactControls(items);
  const blockedRoot = windows && (blockedWindow({ sensitiveRoot, windowPath }) ||
    blockedPath(windowPath, blocked));
  return {
    path: 'Window ' + hash.slice(0, 10),
    heading: (kind === 'windows' ? 'FlaUI · ' : '') + provider.toUpperCase(),
    digest: hash,
    controls: items,
    ...(blockedRoot ? { sensitiveRoot: true } : {}),
    ...(windows && !blockedRoot && Array.isArray(windowPath) && windowPath.length === 1 &&
      typeof windowPath[0] === 'string' && /^[a-z0-9_][\w.-]{0,79}$/i.test(windowPath[0])
      ? { windowPath: [...windowPath] } : {}),
    truncated: !!truncated,
    partial: !!partial,
    provider,
  };
}
function available(screen) {
  return screen.controls.filter(
    (c) =>
      !c.sensitive &&
      c.enabled &&
      c.selector &&
      screen.controls.filter((other) => other.selector === c.selector).length === 1,
  );
}
function byKey(screen, key, candidates = available(screen)) {
  const matches = candidates.filter(
    (c) => c.selector === key || (key.startsWith('@id:') ? key.slice(4) === c.automationId : c.name === key),
  );
  if (matches.length !== 1) return;
  if (
    screen.controls.filter((c) => (key.startsWith('@id:') ? c.automationId === key.slice(4) : c.name === key))
      .length !== 1
  )
    return;
  return matches[0];
}

// Keep a one-way veto for explicit selectors and later duplicate observations.
function redactControls(controls, revoked = new Set()) {
  const blocked = new Set();
  for (const c of controls) {
    if (c.sensitive && c.automationId) c.blockedId = digest(c.automationId);
    if (c.blockedId) blocked.add(c.blockedId);
  }
  if (!blocked.size && !controls.some(c => c.sensitive)) return blocked;
  for (const c of controls) {
    if (!c.sensitive && !(c.automationId && blocked.has(digest(c.automationId)))) continue;
    if (c.selector) revoked.add(c.selector);
    if (c.name) revoked.add(c.name);
    if (c.automationId) {
      revoked.add('@id:' + c.automationId);
      revoked.add(c.automationId);
      c.blockedId = digest(c.automationId);
    }
    Object.assign(c, { sensitive: true, name: '', selector: '', automationId: '' });
  }
  return blocked;
}

function blockedPath(path, blocked) {
  return blocked.size && Array.isArray(path) && path.some(id => typeof id === 'string' && blocked.has(digest(id)));
}

function redactScreens(screens, revoked) {
  const blocked = redactControls(screens.flatMap(screen => screen.controls), revoked);
  for (const screen of screens) {
    if (!blockedPath(screen.windowPath, blocked)) continue;
    screen.sensitiveRoot = true;
    delete screen.windowPath;
  }
}

// Persisted discovery can authorize Migration bindings. Apply its stricter
// label rules before a screen merge can discard a name, including legacy scans.
function classifyDiscovery(controls, revoked, source = controls) {
  controls.forEach((control, index) => {
    const raw = source[index];
    if (sensitiveControl(raw)) control.sensitive = true;
    // A broader Migration match vetoes review without revoking the route.
    if (control.sensitive === false && (sensitiveLabel(raw.name) || sensitiveIdentifier.test(raw.automationId ?? '')))
      delete control.sensitive;
  });
  redactControls(controls, revoked);
}

// Screen identity deliberately ignores field names. A later observation of
// the same structure must never clear a sensitivity warning or a duplicate ID.
function mergeControlEvidence(screen, other, revoked) {
  if (blockedWindow(screen) || blockedWindow(other)) {
    screen.sensitiveRoot = true;
    delete screen.windowPath;
  }
  if (JSON.stringify(screen.windowPath) !== JSON.stringify(other.windowPath)) delete screen.windowPath;
  screen.controls.forEach((control, index) => {
    const observed = other.controls[index];
    if (observed?.treeUnique !== true) delete control.treeUnique;
    if (!control.sensitive && !observed?.sensitive) {
      // Only unanimous, explicit clearance permits Migration review.
      if (control.sensitive !== false || observed?.sensitive !== false) delete control.sensitive;
      return;
    }
    control.sensitive = true;
    control.blockedId ||= observed?.blockedId;
    redactControls([control], revoked);
  });
}

// Journeys contain selectors without source screens. Discard any route
// using a revoked selector, even if another screen also used that label.
function redactRoutes(revoked, screens, edges, boundaries) {
  if (!revoked.size) return;
  for (const screen of screens)
    if (screen.journey?.some(label => revoked.has(label))) screen.journey = null;
  for (let i = edges.length - 1; i >= 0; i--)
    if (revoked.has(edges[i].label)) edges.splice(i, 1);
  for (const boundary of boundaries)
    if (revoked.has(boundary.label)) delete boundary.label;
}

export function sessionMap(kind) {
  const screens = [],
    edges = [],
    boundaries = [];
  let previous,
    token,
    journey = [];
  function observe(snapshot, step) {
    const current = screenOf(snapshot, kind);
    if (previous && !step && previous.digest !== current.digest) journey = null;
    if (previous && step) {
      const complete = !previous.truncated && !current.truncated && !previous.partial && !current.partial;
      const verified = kind !== 'windows' || (complete && previous.digest !== current.digest);
      const action = verified && step.startsWith('click ') && byKey(previous, step.slice(6));
      if (!action || !complete) journey = null;
      else if (journey) journey = [...journey, action.selector];
      if (action) edges.push({ from: previous.path, to: current.path, label: action.selector });
      else if (previous.path !== current.path || (kind === 'windows' && step.startsWith('click ')))
        boundaries.push({
          from: previous.path,
          label: current.path,
          reason: 'Transition needs review. No reusable action captured.',
        });
    }
    const known = screens.find((s) => s.digest === current.digest);
    if (kind === 'windows') {
      const revoked = new Set();
      classifyDiscovery(current.controls, revoked, snapshot.controls);
      if (known) {
        mergeControlEvidence(known, current, revoked);
        mergeControlEvidence(current, known, revoked);
      }
      redactScreens([...screens, current], revoked);
      redactRoutes(revoked, screens, edges, boundaries);
      if (journey?.some(label => revoked.has(label))) journey = null;
    }
    // Keep the observed edges, but omit a completed detour from subsequent reusable paths.
    if (known?.journey && journey && known.journey.length < journey.length) journey = known.journey;
    if (!known) {
      screens.push({ ...current, journey });
      if (current.partial)
        boundaries.push({
          from: current.path,
          reason: 'Partial coverage. Embedded, custom or foreign content needs review.',
        });
      if (current.truncated || !available(current).length || current.provider === 'legacy')
        boundaries.push({
          from: current.path,
          reason: current.truncated
            ? 'Inventory limited to 200 controls.'
            : 'No reliable action found. Inspect UIA support, OCR or an approved image.',
        });
      for (const c of current.controls.filter((c) => c.role === 'button' && (!c.enabled || !c.selector)))
        boundaries.push({
          from: current.path,
          label: c.sensitive ? '' : c.name || c.automationId,
          reason: c.enabled ? 'Ambiguous or unnamed control' : 'Disabled or unknown state',
        });
    }
    previous = current;
    token = snapshot.windowToken;
  }
  function verify(snapshot) {
    requireValid(
      previous?.digest === screenOf(snapshot, kind).digest && snapshot.windowToken === token,
      'The reviewed window changed. Refresh and review before acting.',
    );
  }
  return { observe, verify, result: { native: true, surface: kind, screens, edges, boundaries } };
}
export function combineMaps(scans) {
  if (!scans.length) return;
  const unique = (key, identify) => [
    ...new Map(scans.flatMap((s) => s[key]).map((x) => [identify(x), x])).values(),
  ];
  const screens = unique('screens', (s) => s.digest);
  const revoked = new Set();
  if (scans[0].surface === 'windows') {
    const byDigest = new Map(screens.map(screen => [screen.digest, screen]));
    for (const scan of scans)
      for (const screen of scan.screens) {
        classifyDiscovery(screen.controls, revoked);
        mergeControlEvidence(byDigest.get(screen.digest), screen, revoked);
      }
    // A superseded inventory may still supply a journey or edge label.
    redactScreens(scans.flatMap(scan => scan.screens), revoked);
  }
  // Prefer the shortest complete recorded path, independent of later opening inventories.
  const paths = new Map();
  for (const scan of scans)
    for (const s of scan.screens)
      if (s.journey && s.journey.length < (paths.get(s.digest)?.length ?? Infinity))
        paths.set(s.digest, s.journey);
  for (const s of screens) s.journey = paths.get(s.digest) ?? null;
  const edges = unique('edges', JSON.stringify),
    boundaries = unique('boundaries', JSON.stringify);
  redactRoutes(revoked, screens, edges, boundaries);
  const known = screens.flatMap((s) => available(s).map((c) => [s.path, c.selector]));
  const reached = known.filter(([from, label]) =>
    edges.some((e) => e.from === from && e.label === label),
  ).length;
  return {
    native: true,
    surface: scans[0].surface,
    screens,
    edges,
    boundaries,
    known,
    reached,
    sessions: scans.length,
  };
}

// screenOf preserves inventory order but erases blocked names and IDs. Match
// them only against the live snapshot, without retaining them in the decision.
function blockedKey(snapshot, screen, key) {
  key = key.trim();
  const scope = key.startsWith('@scope:') ? key.slice(7).split('/') : null;
  return screen.controls.some((control, index) => {
    if (!control.sensitive) return false;
    const raw = snapshot.controls[index];
    if (scope) {
      if (raw.selector?.startsWith('@scope:')) return raw.selector === key;
      // The pinned inventory excludes child windows. An ID in the root
      // cannot identify a target across a window boundary.
      const path = snapshot.windowPath;
      if (Array.isArray(path) && path.length &&
          (scope.length !== path.length + 1 || path.some((part, i) => part !== scope[i]))) return false;
      // Older snapshots lack ownership metadata. Keep ambiguous matches blocked.
      const id = scope.at(-1);
      return raw.automationId === id || raw.selector === '@id:' + id;
    }
    return raw.selector === key ||
      (key.startsWith('@id:') ? raw.automationId === key.slice(4) : raw.name === key);
  });
}

export async function windowsDecision(driver, step, protectedSession = false) {
  const snapshot = await driver.snapshot();
  const screen = screenOf(snapshot);
  const buttons = available(screen);
  const explicit = step.startsWith('choose ');
  const requested = explicit ? step.slice(7).split(' / ') : [step.slice(6)];
  requireValid(
    !requested.some(key => blockedKey(snapshot, screen, key)),
    'A requested Windows control is unavailable. Inspect enabled controls in Desktop.',
  );
  // A reviewed click carries the same syntax as any exact Windows selector.
  // Only the pinned runner can resolve scopes and non-button targets. Never
  // offer or reuse a substitute, even when the original target has vanished.
  if (!explicit && (screen.truncated || /^@(id|scope):/.test(requested[0].trim()))) return null;
  const candidates = requested.map((key) => byKey(screen, key));
  if (!explicit && candidates[0]) return null;
  if (explicit)
    requireValid(
      candidates.every(Boolean),
      'A requested Windows choice is unavailable. Inspect enabled controls in Desktop.',
    );
  const options = explicit ? candidates : buttons.slice(0, 20);
  requireValid(options.length, 'No unambiguous enabled Windows actions. Inspect the screen in Desktop.');
  const choices = options.map((c) => c.selector);
  requireValid(new Set(choices).size === choices.length, 'Choose distinct Windows controls.');
  const reusable =
    !risk.test(step) &&
    !protectedSession &&
    !screen.truncated &&
    !screen.partial &&
    !!snapshot.windowIdentity &&
    !!snapshot.windowToken &&
    screen.provider !== 'legacy' &&
    options.every(
      (c) =>
        c.automationId &&
        !risk.test(c.name + ' ' + c.automationId) &&
        screen.controls.filter((o) => o.automationId === c.automationId).length === 1,
    );
  return {
    choices,
    reusable,
    signature: [screen.digest, choices],
    reason: explicit
      ? 'Windows workflow choice'
      : 'Windows control unavailable. Select a correction or abort.',
    async perform(index) {
      requireValid(Number.isInteger(index) && choices[index], 'Choose an enabled control.');
      const live = await driver.snapshot(true);
      const updated = screenOf(live);
      requireValid(
        live.windowToken === snapshot.windowToken &&
          updated.digest === screen.digest &&
          !requested.some(key => blockedKey(live, updated, key)) &&
          !blockedKey(live, updated, choices[index]) &&
          byKey(updated, choices[index])?.name === options[index].name,
        'Windows controls changed. Inspect the screen again.',
      );
      await driver.step('click ' + choices[index]);
    },
  };
}

async function confirmationSnapshot(driver) {
  await new Promise((resolve) => setTimeout(resolve, 200));
  return driver.snapshot(true);
}

function stableTransition(snapshot, after, checkInputs = false) {
  // The map digest deliberately omits edit labels and off-inventory controls.
  const inputs = view => [view.editsComplete, withExtraEdits(view).filter(c => c.role === 'input')];
  return snapshot.windowToken === after.windowToken && screenOf(snapshot).digest === screenOf(after).digest &&
    (!checkInputs || digest(inputs(snapshot)) === digest(inputs(after)));
}

export async function verifyTransition(driver, snapshot, checkInputs = false) {
  const after = await confirmationSnapshot(driver);
  requireValid(stableTransition(snapshot, after, checkInputs), 'Unstable result. No transition learned.');
  return after;
}

// Each hop is a click approved by label, never a coordinate generated by a model.
export async function navigateRoute({ driver, kind, labels, goal, vision, observe, steps, interpret }) {
  requireValid(
    Array.isArray(labels) &&
      labels.length > 0 &&
      labels.length <= 5 &&
      new Set(labels).size === labels.length &&
      labels.every((s) => safe(s) && s.trim() && !risk.test(s) && !s.startsWith('@id:')) &&
      typeof goal === 'string' &&
      goal.trim() &&
      goal.length <= 200 &&
      steps.length + labels.length < 24,
    'Enter a goal and up to five unique, low-risk navigation labels. Leave room for an assertion.',
  );
  const remaining = [...labels],
    seen = new Set();
  for (;;) {
    const snapshot = await driver.snapshot();
    const screen = screenOf(snapshot, kind);
    if (kind === 'windows') observe(snapshot);
    if (snapshot.text?.includes(goal)) return 'Goal text found. Add an assertion in Review.';
    if (!remaining.length) return 'Route finished. Verify the result before continuing.';
    if (screen.truncated || screen.partial || seen.has(screen.digest))
      return 'Stopped at an incomplete or repeated screen. Inspect the current view.';
    seen.add(screen.digest);
    const choices = remaining.filter((key) => {
      const c = byKey(screen, key);
      return c && !risk.test(c.name + ' ' + c.automationId);
    });
    if (!choices.length) return 'Stopped. No unique approved control is available.';
    let next = choices[0];
    if (vision) {
      const advice = await interpret({
        image: (await driver.screenshot()).toString('base64'),
        controls: screen.controls,
        question:
          'Find ' +
          goal +
          '. Choose only from ' +
          JSON.stringify(choices) +
          '. Return empty selector if unsure or done.',
      });
      if (!choices.includes(advice.selector)) return 'Stopped for review. ' + advice.answer;
      next = advice.selector;
    } else if (choices.length > 1)
      return 'Multiple approved actions are possible. Choose the next one yourself.';
    const live = await driver.snapshot(kind === 'windows');
    const updated = screenOf(live, kind);
    if (
      updated.digest !== screen.digest ||
      snapshot.windowToken !== live.windowToken ||
      byKey(updated, next)?.selector !== byKey(screen, next)?.selector
    )
      return 'Screen changed. Refresh controls before continuing.';
    const step = 'click ' + byKey(screen, next).selector;
    await driver.step(step);
    steps.push(step);
    remaining.splice(remaining.indexOf(next), 1);
    const after = await driver.snapshot();
    if (kind === 'windows') await verifyTransition(driver, after);
    observe(after, step);
  }
}

// One decision per request keeps progress visible and lets the operator stop between screens.
// The model sees the route, but only the runner can resolve and execute a control.
const mutation =
  /logout|log out|sign[-_ ]?out|sign[-_ ]?in|login|reset|publish|create|update|edit|write|upload|download|export|import|print|run\b|execute|order now|checkout|buy|cancel|accept|reject|enable|disable|install|invite|share|sync|revoke|erase|clear|add\b|activate|\b(new|ok|yes|no|start|finish|continue|next|connect|disconnect|copy|move|cut|paste|undo|redo|restart|stop)\b/i;
const navigationLabel =
  /\b(menu|more|tools|file|view|help|home|back|return|settings|options|preferences|reports?|history|details|orders|accounts?|inventory|customers?|products?|search|browse|dashboard|navigation|tabs?|shortcuts?|administration|manage|profile|window|about|support|library|list|overview|advanced|billing|records?|activity|analytics|scheduling|schedule overview|calendar|dispatch board|queue|resources|catalog|directory|operations|workflows)\b/i;
// A compound noun ending in "stop" can qualify a lookup. Keep the
// command veto for leading verbs and for every unrelated destination.
function unsafeNavigation(label, goal) {
  if (risk.test(label)) return true;
  if (!mutation.test(label)) return false;
  if (!goal || !requiresSearchInput(goal) || !related(goal, label)) return true;
  return mutation.test(label.replace(/\b([\p{L}\p{N}]+)\s+stop(?=\s+(?:search|look\s*up|query|panel)\b)/giu,
    (phrase, prefix) => subject(prefix).length ? prefix : phrase));
}

function navigable(c, windows) {
  return (
    (c.name || c.reviewLabel) &&
    c.name.trim() === c.name &&
    !c.name.startsWith('@id:') &&
    (/^(MenuShortcut|MenuItem|TabItem|TreeItem|Hyperlink|link|tab|menu)$/i.test(c.controlType) ||
      c.controlType === 'ReviewedIcon' ||
      (/^(button|CustomInvoke)$/i.test(c.controlType) && (navigationLabel.test(c.name) || (windows && searchLabel.test(c.name)))))
  );
}

const coverageLabels = {
  inventoryLimit: 'inventory limited to 200 controls',
  opaqueRegion: 'custom, grid or document region has incomplete accessibility',
  depthLimit: 'tree depth limit reached',
  foreignTree: 'foreign process subtree skipped',
  navigationLimit: 'navigation index limited to 512 controls',
};

function navigationLabels(c) {
  const { helpText, description, shortcutHint } = c;
  const labels = [helpText, description, shortcutHint].filter(Boolean);
  if (labels.some((s) => !safe(s) || s.length > 120 || sensitiveNavigationText(s) ||
      risk.test(s) || mutation.test(s)) || (shortcutHint && !/^F(?:[1-9]|1[0-2])$/.test(shortcutHint)))
    return null;
  return labels;
}

function navigationIndex(snapshot) {
  const reasons = snapshot.coverageReasons;
  if (
    !snapshot.windowToken ||
    !snapshot.windowIdentity ||
    !['uia2', 'uia3'].includes(snapshot.backend) ||
    !Array.isArray(reasons) ||
    !reasons.every((r) => ['inventoryLimit', 'opaqueRegion', 'navigationLimit'].includes(r)) ||
    (snapshot.partial && !reasons.includes('opaqueRegion')) ||
    (snapshot.truncated && !reasons.includes('inventoryLimit')) ||
    !Array.isArray(snapshot.navigation) ||
    (!reasons.length && !snapshot.navigationHints?.length &&
      !snapshot.navigation.some((c) => c?.sensitive || c?.helpText || c?.description || c?.shortcutHint ||
        ['BlankFormLauncher', 'MenuShortcut'].includes(c?.controlType))) ||
    snapshot.navigation.length > 512 ||
    !/^[a-f0-9]{64}$/i.test(snapshot.navigationStamp)
  )
    return;
  const controls = normalizedControls(snapshot.navigation, true);
  controls.forEach((c, i) => {
    if (!c.selector || c.sensitive || c.role !== 'button') return;
    const labels = navigationLabels(snapshot.navigation[i]);
    if (!labels) {
      c.sensitive = true;
      return;
    }
    if (!labels.length) return;
    if (c.controlType === 'MenuShortcut') {
      // The native menu caption comes from a child. Parent evidence must
      // corroborate it before the synthetic selector can send a key.
      const [key, ...rest] = c.name.toLowerCase().split(' ');
      const label = rest.join(' ');
      const allowed = [key, label, key + ' ' + label, label + ' (' + key + ')'];
      if (labels.some(value => !allowed.includes(value.toLowerCase()))) c.sensitive = true;
      return;
    }
    const name = [...new Set([c.name, ...labels].filter(Boolean))].join(' · ');
    // Never fall back to the unqualified name when evidence cannot be displayed.
    if (!safe(name)) {
      c.sensitive = true;
      return;
    }
    if (c.controlType === 'CustomInvoke' && c.selector !== '@id:' + c.automationId) return;
    if (c.controlType === 'BlankFormLauncher') return;
    if (navigable(c, true) || navigationLabel.test(name) || searchLabel.test(name)) {
      // Preserve the exact UIA selector and require review of all provider labels.
      c.reviewLabel = name;
      c.controlType = 'ReviewedIcon';
    }
  });
  redactControls(controls);
  for (const c of controls) {
    // A named navigation ID may identify an icon. Do not convert arbitrary IDs into model clicks.
    if (
      ['CustomInvoke', 'Button'].includes(c.controlType) &&
      c.selector === '@id:' + c.automationId &&
      (!c.name || !navigationLabel.test(c.name))
    ) {
      const words = c.automationId.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
      if (navigationLabel.test(words) && !risk.test(words) && !mutation.test(words)) {
        c.name ||= words;
        c.controlType = 'ReviewedIcon';
      }
    }
  }
  const hints = [];
  if (Array.isArray(snapshot.navigationHints)) {
    for (const item of snapshot.navigationHints.slice(0, 64)) {
      if (!item || sensitiveControl(item) || sensitiveLabel(item.automationId) || item.selector) continue;
      const labels = navigationLabels(item);
      if (!labels || !safe(item.name) || sensitiveNavigationText(item.name)) continue;
      const label = [item.name, ...labels].filter(Boolean).join(' · ');
      if (safe(label) && !risk.test(label) && !mutation.test(label) &&
          (searchLabel.test(label) || navigationLabel.test(label))) hints.push(label);
    }
  }
  return { controls, hints };
}

const searchLabel = /\b(search|look\s*up|find|browse|query)\b/i;
function searchInputLabel(label) {
  return /\b(search|look\s*up|find|query)\b/i.test(words(label).join(' '));
}
function requiresSearchInput(goal) {
  return /\b(search|look\s*up|query)\b/i.test(goal) ||
    (/\b(find|browse)\b/i.test(goal) && /\b(input|field|typing|entering|query|textbox)\b/i.test(goal));
}

function words(text) {
  return text.replace(/^@id:/, '').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z])/g, '$1 $2').match(/[\p{L}]+|\p{N}+/gu) || [];
}
// Compare the full subject in each piece of evidence independently. UI
// vocabulary adds no subject, but an extra qualifier can change the workflow.
function subject(text) {
  // Ignore function-key annotations and generic toolbar slot IDs only.
  if (/^(?:tool|icon|btn)\d+$/i.test(text)) return [];
  return words((text || '').replace(/\bF(?:[1-9]|1[0-2])\b/gi, '')).filter(word =>
    /^[A-Z]{2}$/.test(word) ||
    !/^(to|of|on|me|look|up|the|and|for|show|view|search|lookup|find|browse|panel|input|field|screen|enter|form|dialog|window|menu|navigation|button|query|please|navigate|launch|page|edit|box|textbox|txt|btn|icon|tool|toolbar|cmd|command|shortcut|nav|press|click)$/i.test(word)).map(word => word.toLowerCase());
}

function purpose(goal, label) {
  // Strip only a trailing instruction. These words can also name the workflow.
  const requested = subject(goal.replace(/^\s*(?:please\s+)?open\s+/i, '').replace(/^\s*(?:a|an)\s+/, '').replace(
    /\s+(?:and\s+)?(?:stop(?:\s+here)?\s*)?(?:before|without)\s+(?:any\s+)?(?:typing|input|entering|filling|submitting)(?:\s+(?:any|a|the|data|text|value|anything|query|field|input))*[.!]?\s*$/i, '')
    .replace(/\s+and\s+stop[.!]?\s*$/i, ''));
  const available = subject(label);
  if (!available.length) return 'unknown';
  return requested.length === available.length && requested.every((word, i) => word === available[i])
    ? 'match' : 'conflict';
}

function related(goal, ...labels) {
  const evidence = labels.map(label => purpose(goal, label));
  return evidence.includes('match') && !evidence.includes('conflict');
}

function configuredDestination(goal, label, expected) {
  // A generic panel caption supplies no workflow evidence. Keep qualifiers
  // in named destinations and automation IDs, including Entry and Open.
  return /^entry (?:panel|form|dialog|window)$/i.test(expected)
    ? related(goal, label) : related(goal, label, expected);
}

function withExtraEdits(snapshot) {
  return snapshot.extraEdits ? [...snapshot.controls, ...snapshot.extraEdits] : snapshot.controls;
}

function destinationInput(snapshot, goal, ...priorScreens) {
  // Older agents cannot rule out an existing edit beyond the inventory limit.
  if (priorScreens.some(before => !before.extraEdits && (before.editsComplete === false ||
      ((before.truncated || before.controls.length > 200) && before.editsComplete !== true)))) return false;
  const previous = priorScreens.flatMap(withExtraEdits);
  return !blockedWindow(snapshot) && withExtraEdits(snapshot).some((c) =>
    c.role === 'input' && (!c.controlType || c.controlType === 'Edit') && c.enabled === true &&
    !previous.some((old) => c.automationId ? old.automationId === c.automationId :
      old.role === 'input' && old.name === c.name) &&
    !sensitiveControl(c) && related(goal, c.name, c.automationId) &&
    [c.name, c.automationId].some(label => label && searchInputLabel(label)));
}

function shortcutConflict(goal, item) {
  return [item.name, item.description, item.helpText, item.automationId]
    .some(label => purpose(goal, label) === 'conflict');
}

// A tooltip cannot establish a binding. A conflicting label can veto one.
function contradictsShortcut(view, key, goal, rejected) {
  if ((view.navigation != null && (!Array.isArray(view.navigation) || view.navigation.length > 512)) ||
      (view.navigationHints != null && (!Array.isArray(view.navigationHints) || view.navigationHints.length > 64)))
    return true;
  const buttons = goal ? view.controls.filter(c => c.role === 'button') : [];
  for (const item of [...buttons, ...(view.navigation || []), ...(view.navigationHints || [])]) {
    if ([item?.description, item?.helpText, item?.shortcutHint].some(label => label?.length > 120) ||
        (item?.controlType === 'NavigationHint' && item.name?.length > 120)) return true;
    // Custom toolbars can expose an accelerator only through automation ID.
    // This can veto an imported binding, though it cannot establish one.
    const text = [item?.name, item?.description, item?.helpText, item?.shortcutHint, item?.automationId].join(' ');
    if (!text.toUpperCase().split(/\W+/).includes(key) &&
        !(item?.selector && item.selector === view.bindings[key])) continue;
    if (item.enabled === false || rejected.includes(item.selector) || sensitiveControl(item) || sensitiveLabel(item.automationId) ||
        sensitiveNavigationText(text) || risk.test(text) || mutation.test(text)) return true;
    if (goal && shortcutConflict(goal, item)) return true;
  }
  return false;
}

// Only a reviewed scenario's initial transition is independent of prior
// actions. Use the next edit selector as a check, never carry its value.
function reviewedKeys(plan, goal) {
  if (!/^[a-f0-9]{64}$/.test(plan?.version) || typeof plan.script !== 'string' ||
      plan.script.length > 100000 || !requiresSearchInput(goal)) return [];
  const keys = new Map();
  for (const [line, scenario] of plan.script.split('\n').entries()) {
    const { steps, profile, edge } = splitScenario(scenario.trim());
    for (const [i, step] of steps.entries()) {
      const action = windowsAction(step);
      if (action?.op !== 'shortcut') continue;
      const { name: key, expected } = action;
      const input = /^(?:activate-)?fill (@id:[\w.-]{1,80}) = .+/.exec(steps[i + 1])?.[1];
      const previous = keys.get(key);
      if (profile || edge || i || !input || !/^@id:[\w.-]{1,80}$/.test(expected) || expected === input ||
          risk.test(expected) || mutation.test(expected) ||
          sensitiveIdentifier.test(expected + ' ' + input) || unsafeNavigation(words(expected).join(' '), goal) ||
          unsafeNavigation(words(input).join(' '), goal) ||
          !searchInputLabel(input) || !related(goal, expected) || !related(goal, input) || previous === null ||
          (previous && (previous.expected !== expected || previous.input !== input))) {
        keys.set(key, null);
      } else if (!previous) {
        keys.set(key, { key, expected, input, goal, revision: digest(plan), label: 'Reviewed knowledge ' + plan.version.slice(0, 8) +
          ' line ' + (line + 1) + ' · verify input ' + input });
      }
    }
  }
  return [...keys.values()].filter(Boolean);
}

function approvedKeys(target, snapshot, history, entries, reviewed = []) {
  if (
    !target ||
    inlineMenu(snapshot) ||
    !snapshot.windowToken ||
    !snapshot.windowIdentity ||
    !/^[a-f0-9]{64}$/i.test(snapshot.shortcutStamp) ||
    !snapshot.bindings ||
    typeof snapshot.bindings !== 'object' ||
    Array.isArray(snapshot.bindings) ||
    !['uia2', 'uia3'].includes(snapshot.backend)
  )
    return [];
  if (!entries) {
    try {
      entries = JSON.parse(process.env.PACK_WINDOWS_SHORTCUTS || '{}')[target] ?? [];
    } catch {
      return [];
    }
  }
  if (!Array.isArray(entries) || entries.length > 12) return [];
  const fallback = reviewed.filter(({ key }) => !entries.some((entry) => entry?.key === key));
  return [...entries, ...fallback].flatMap((entry) => {
    const { key, label, expected } = entry || {};
    const bound = Object.hasOwn(snapshot.bindings, key);
    const imported = fallback.includes(entry);
    const binding = imported && bound ? snapshot.bindings[key] : entry?.binding ?? '';
    if (imported && bound) {
      if (!binding || typeof binding !== 'string' || sensitiveNavigationText(binding)) return [];
      const controls = snapshot.navigation?.some(c => c.selector === binding)
        ? snapshot.navigation : snapshot.controls;
      const control = byKey({ controls }, binding);
      if (!control || control.enabled !== true || sensitiveControl(control) || control.role !== 'button' ||
          !navigationLabels(control) || (control.shortcutHint && control.shortcutHint !== key)) return [];
      const title = [control.name, control.helpText, control.description].join(' ');
      if (risk.test(title) || mutation.test(title) || shortcutConflict(entry.goal, control)) return [];
    }
    if (
      typeof key !== 'string' ||
      !/^F(?:[1-9]|1[0-2])$/.test(key) ||
      (!fallback.includes(entry) && entries.filter((other) => other?.key === key).length !== 1) ||
      ![label, expected, binding].every((s) => safe(s) && s === s.trim() && !s.includes(' -> ')) ||
      !label ||
      !expected ||
      expected === '@id:' ||
      risk.test(label + ' ' + binding) ||
      mutation.test(label + ' ' + binding) ||
      history.some((h) => h.key === key)
    )
      return [];
    if (bound ? !binding || snapshot.bindings[key] !== binding : binding !== '') return [];
    if (withExtraEdits(snapshot).some((c) => c.name === expected || '@id:' + c.automationId === expected)) return [];
    return [{ key, expected, binding, name: label, selector: 'shortcut ' + key + ' -> ' + expected,
      ...(fallback.includes(entry) ? { input: entry.input, revision: entry.revision } : {}) }];
  });
}

// A caption authorizes only its own reviewed menu group. Another control
// advertising the same accelerator makes the destination ambiguous.
function competingKey(view, menu) {
  const key = menu.name.split(' ')[0];
  if (Object.hasOwn(view.bindings || {}, key)) return true;
  return [...(view.navigation || []), ...(view.navigationHints || []), ...view.controls].some(other =>
    other && !(other.selector && other.selector === menu.selector) &&
    [other.name, other.automationId, other.description, other.helpText, other.shortcutHint].some(label =>
      typeof label === 'string' && label.toUpperCase().split(/[^A-Z0-9]+/).includes(key)));
}

function filters(source, prior, history, notices, snapshot, limit, goal, indexed, windows) {
  const candidates = !limit && source ? available(source) : [];
  const rejected = {};
  const choices = [];
  function rejectReason(c) {
    if (limit) return 'limit';
    if (!c.enabled) return 'disabled';
    if (!c.selector) return 'noSelector';
    if (byKey(source, c.selector, candidates) !== c) return 'ambiguous';
    if (c.controlType === 'CustomInvoke' && (!c.automationId || c.selector !== '@id:' + c.automationId))
      return 'customIdentity';
    if (
      c.controlType === 'MenuShortcut' &&
      (!indexed ||
        c.selector !== '@id:' + c.automationId ||
        !/^(group|item)[A-Z][a-zA-Z0-9_]{1,70}$/.test(c.automationId) ||
        !/^F(?:[1-9]|1[0-2]) /.test(c.name))
    )
      return 'shortcutIdentity';
    if (c.controlType === 'MenuShortcut') {
      const key = c.name.split(' ')[0];
      if (history.some(h => h.key === key)) return 'alreadyTried';
      if (competingKey(snapshot, c)) return 'shortcutIdentity';
    }
    if (c.controlType === 'BlankFormLauncher') {
      const requested =
        indexed &&
        /^open (?:a |an |the )?blank [\p{L}0-9 -]{1,100} form (?:and )?stop before saving[.!]?$/iu.test(
          goal.trim(),
        );
      return requested &&
        source.controls.filter((item) => item.controlType === 'BlankFormLauncher').length === 1 &&
        /^&?(Add|New)(\.\.\.|…)$/i.test(c.name) &&
        /^((btn|button)(Add|New)|[0-9]{1,18})$/i.test(c.automationId) &&
        c.selector === c.name &&
        !prior.length
        ? undefined
        : 'unsafe';
    }
    const label = c.name + ' ' + c.automationId;
    if (unsafeNavigation(label, goal)) return 'unsafe';
    if (!navigable(c, windows)) return 'navigationLabel';
    if (prior.some((h) => h.selector === c.selector)) return 'alreadyTried';
  }
  for (const c of source?.controls || []) {
    if (c.role !== 'button') continue;
    const reason = rejectReason(c);
    if (reason) rejected[reason] = (rejected[reason] || 0) + 1;
    else if (c.reviewLabel) {
      const { reviewLabel, ...choice } = c;
      choices.push({ ...choice, name: reviewLabel });
    } else choices.push(c);
  }
  if (notices) {
    const counts = (obj, keys) =>
      keys
        .filter((k) => Number.isSafeInteger(obj?.[k]) && obj[k] > 0)
        .map((k) => k + '=' + obj[k])
        .join(', ') || 'none';
    const omissions = counts(snapshot.navigationExcluded, [
      'dataRegion',
      'nonAction',
      'disabled',
      'unnamed',
      'ambiguous',
      'oversize',
      'noInvoke',
      'indexLimit',
      'focusUnavailable',
    ]);
    notices.push(
      'Navigation · index omissions: ' +
        (snapshot.navigationExcluded ? omissions : 'unknown') +
        ' · filter rejections: ' +
        counts(rejected, Object.keys(rejected)) +
        ' · eligible=' +
        choices.length,
    );
  }
  return choices;
}

// An older helper can report stable native focus despite an inline UIA popup.
function inlineMenu(snapshot) {
  return snapshot.controls.some(control => control.controlType === 'Menu' ||
    (control.controlType === 'MenuItem' && control.menuBarItem !== true) ||
    control.expanded === true ||
    ((control.controlType === 'Custom' ? control.collapsed !== true :
      ['Pane', 'Group', 'ToolBar', 'List', 'Tree'].includes(control.controlType)) &&
      control.automationId?.trim().endsWith('Menu')));
}

function shortcutMarker(snapshot, expected) {
  if (inlineMenu(snapshot)) return false;
  if (!snapshot.windowToken || snapshot.coverageReasons?.some(r => ['depthLimit', 'foreignTree', 'skippedWindow'].includes(r)))
    return false;
  const matches = snapshot.controls.filter(c => expected.startsWith('@id:')
    ? c.automationId === expected.slice(4) : c.name === expected);
  // The agent checks the requested selector against the full visible tree.
  // A missing match on a current inspection overrides the bounded inventory.
  if (!['stable', 'changed'].includes(snapshot.shortcutFocus) || snapshot.shortcutMatch !== expected) return false;
  if (!matches.length) return snapshot.truncated === true;
  if (matches.length !== 1) return false;
  const [marker] = matches;
  // Native counts include the visible controls omitted from the inventory.
  const unique = expected.startsWith('@id:') ? marker.uniqueShortcutId : marker.uniqueShortcutName;
  if (unique !== true && (unique !== undefined || snapshot.truncated || snapshot.partial ||
      snapshot.coverageReasons?.includes('inventoryLimit'))) return false;
  return marker.role !== 'input' && !['Edit', 'MenuBar', 'Menu', 'MenuItem'].includes(marker.controlType);
}

export async function selectRecordingWindow(recording, choice) {
  requireValid(recording.windowChoices?.some(c => c.number === choice), 'Refresh the window list and choose a number.');
  const count = recording.windowChoices.length;
  recording.windowChoices = null;
  const pending = recording.pendingOutcome;
  if (pending?.shortcut) pending.selection = null;
  try {
    const selected = await recording.driver.selectWindow(choice);
    if (pending?.shortcut && selected?.candidates === count) pending.selection = selected;
  } catch (error) {
    if (!recording.pendingOutcome || !error.focusRequired || error.authRequired) throw error;
    return { id: recording.id, steps: recording.steps, paused: true, readOnly: true, learning: false,
      controls: [], image: null, more: false,
      text: 'Window changed. Choose window again for a read-only check. No action will be repeated.' };
  }
}

export function inspectShortcut(snapshot, expected, selection) {
  // Changed focus is useful only after an explicit, verified window selection.
  const pinned = selection === undefined ? snapshot.shortcutFocus === 'stable' :
    selection && typeof selection.windowToken === 'string' && /^\d+$/.test(selection.windowToken) &&
    Number.isInteger(selection.candidates) && selection.candidates >= 1 && selection.candidates <= 12 &&
    snapshot.windowToken === selection.windowToken && snapshot.candidates === selection.candidates;
  const status = pinned && shortcutMarker(snapshot, expected) ? 'Expected control visible in the selected window.'
    : snapshot.truncated || snapshot.partial ? 'Incomplete window evidence.' : 'Expected control unconfirmed.';
  return status + ' Read-only inspection. No step recorded. Do not repeat the shortcut.';
}

export async function exploreGoal({
  driver,
  kind,
  goal,
  history,
  steps,
  observe,
  interpret,
  route,
  reply,
  target,
  shortcuts,
  approvedNavigation,
  notices,
}) {
  requireValid(
    typeof goal === 'string' && goal.trim() && goal.length <= 200,
    'Describe a goal in up to 200 characters.',
  );
  const pinned = kind === 'windows';
  const snapshot = await driver.snapshot(pinned);
  const screen = screenOf(snapshot, kind);
  const search = pinned && route && requiresSearchInput(goal);
  const pending = search ? (route.pending ??= []) : [];
  const last = pending.at(-1)?.after;
  if (last && (last.windowToken !== snapshot.windowToken || screenOf(last).digest !== screen.digest ||
      last.text !== snapshot.text || last.navigationStamp !== snapshot.navigationStamp))
    return { more: false, guidance: 'Screen changed between actions. Pending clicks discarded. Inspect the screen.' };
  if (!last) observe(snapshot);
  const path = history.concat(pending.map(hop => hop.action));
  const prior = path.filter((h) => h.from === screen.digest);
  const complete = !screen.partial && !screen.truncated && screen.provider !== 'legacy';
  const limit = path.length >= 5 || steps.length + pending.length >= 23;
  const index = pinned ? navigationIndex(snapshot) : undefined;
  const source = index || (complete ? screen : undefined);
  const rejected = pinned && route?.rejected?.from === screen.digest ? route.rejected.selectors : [];
  const candidates = filters(source, prior, path, pinned && notices, snapshot, limit, goal, !!index, pinned);
  const choices = candidates.filter((c) => !rejected.includes(c.selector));
  const loadKeys = async (view) => {
    if (!pinned || !source || limit || !route) return [];
    // Keep rejected controls in the equivalence check even without a UIA
    // binding. Removing the click must not unlock the same action by key.
    const matches = search ? candidates.filter(c =>
      related(goal, c.automationId, ...c.name.split(' · '))) : [];
    if (matches.some(c => rejected.includes(c.selector))) return [];
    const fallback = search && !path.length && approvedNavigation && driver.lookup && view.shortcutStamp &&
      view.verifiesDestinationInput === true && view.bindings && matches.every(c => Object.values(view.bindings).includes(c.selector))
      ? reviewedKeys(await approvedNavigation(target), goal)
          .filter(({ key, input }) => matches.every(c => view.bindings[key] === c.selector) &&
            !withExtraEdits(view).some(c => '@id:' + c.automationId === input)) : [];
    return approvedKeys(target, view, path, shortcuts, fallback)
      .filter((c) => !rejected.includes(c.selector) && !rejected.includes(c.binding) &&
        !contradictsShortcut(view, c.key, search ? goal : undefined, rejected) &&
        (!search || c.input || configuredDestination(goal, c.name, c.expected)));
  };
  let keys = await loadKeys(snapshot);
  let offered = [...choices, ...keys];
  const reasons = Array.isArray(snapshot.coverageReasons)
    ? snapshot.coverageReasons.filter((r) => Object.hasOwn(coverageLabels, r)).map((r) => coverageLabels[r])
    : [];
  const coverage = complete
    ? ''
    : reasons.join(', ') ||
      (screen.truncated ? 'truncated inventory' : 'partial or unverified accessibility');
  // The browser receives an opaque question ID, never an executable step or a screen fingerprint.
  const stamp = () => digest([
    snapshot.windowToken,
    screen.digest,
    snapshot.text,
    screen.controls,
    snapshot.navigationStamp,
    offered,
    keys.length ? snapshot.shortcutStamp : null,
    steps.length,
  ]);
  const ask = (guidance, offer = true) => ({
    guidance,
    more: false,
    ...(route && !limit ? { clarification: question(route, stamp(), offer ? offered : []) } : {}),
  });
  const proposed = route?.question?.proposed;
  const { changed, selected, hint } = resolveQuestion(route, stamp(), offered, reply);
  if (changed) return ask('Screen changed. Review the new choices before continuing.');
  // Only a choice confirms a proposal. Free-form guidance asks for another option.
  if (pinned && proposed && hint) {
    const index = choices.findIndex((c) => c.selector === proposed);
    if (index >= 0) {
      rejected.push(proposed);
      route.rejected = { from: screen.digest, selectors: rejected };
      choices.splice(index, 1);
      keys = await loadKeys(snapshot);
      offered = [...choices, ...keys];
    }
  }
  let advice;
  if (selected) advice = { selector: selected.selector, answer: 'Operator choice' };
  else {
    const image = (await driver.screenshot()).toString('base64');
    try {
      advice = await interpret({
        image,
        controls: choices.map(({ sensitive, treeUnique, ...choice }) => choice),
        question: goal,
        route: {
          surface: kind,
          path: path.map(({ name }) => name),
          triedHere: prior.map(({ name }) => name),
          reviewOnly: !choices.length,
          shortcuts: keys.map(({ key, name }) => [key, name]),
          ...(index?.hints.length ? { toolbarHints: index.hints } : {}),
          coverage,
          hint,
        },
      });
    } catch (error) {
      if (!route || !error.visionUnavailable) throw error;
      return ask('Vision is unavailable. Choose a verified control or retry.');
    }
  }
  const note =
    (coverage ? 'Coverage limited (' + coverage + '). ' : '') +
    (selected ? 'Operator choice.' : (advice.ocr ? 'Image + OCR' : 'Image') + ' · ' + advice.answer);
  const stop = (reason) => ({ guidance: reason + ' ' + note, more: false });
  const live = await driver.snapshot(pinned);
  const updated = screenOf(live, kind);
  if (
    (!index && pinned && navigationIndex(live)) ||
    (index &&
      (snapshot.navigationStamp !== live.navigationStamp ||
        JSON.stringify(index) !== JSON.stringify(navigationIndex(live)))) ||
    snapshot.windowToken !== live.windowToken ||
    updated.digest !== screen.digest ||
    snapshot.text !== live.text ||
    JSON.stringify(updated.controls) !== JSON.stringify(screen.controls)
  )
    return ask('Screen changed. Review before continuing.', false);
  // Closing a menu can restore an edit that predates the entire route.
  const arrivedAtSearch = (stable) => destinationInput(stable, goal, live, ...pending.map(hop => hop.before));
  function recordPending() {
    for (const { step, after, action } of pending) {
      if (step) steps.push(step);
      observe(after, step);
      history.push(action);
    }
    pending.length = 0;
  }
  if (selected?.key) {
    if (reply.confirmKey !== selected.key) return ask('Confirm the visible shortcut and its destination.');
    const fresh = await loadKeys(live);
    if (snapshot.shortcutStamp !== live.shortcutStamp || digest(keys) !== digest(fresh))
      return stop('Shortcut focus or binding changed. Nothing sent.');
    const pause = (reason, evidence) => ({
      pendingShortcut: selected.expected, more: false,
      guidance: reason + ' ' + shortcutMessage(evidence) + ' No step recorded. Do not repeat the shortcut.',
    });
    let result, after;
    try {
      result = await driver.step(selected.selector, {
        shortcutStamp: live.shortcutStamp,
        binding: selected.binding,
        ...(selected.input ? { destinationInput: selected.input } : {}),
      });
      const evidence = shortcutEvidence(result?.shortcutEvidence);
      if (!confirmedShortcut(result) ||
          (evidence.foreground === 'source') !== (result.windowToken === live.windowToken))
        return pause('Shortcut result uncertain.', evidence ?? shortcutEvidence({
          reason: 'incomplete', foreground: 'unknown', focus: 'unknown',
          scans: result?.scans, scanMs: result?.scanMs,
        }));
      after = await driver.snapshot(true);
      const lookupPair = () => driver.lookup(selected.input, selected.expected).catch(() => null);
      const incomplete = selected.input && after.editsComplete !== true && !after.extraEdits &&
        (after.editsComplete === false || after.truncated || after.partial);
      const firstPair = incomplete ? await lookupPair() : null;
      const confirmed = await confirmationSnapshot(driver);
      const inspections = [after, confirmed];
      const focuses = inspections.map(view => view.shortcutFocus);
      if (focuses.some(value => value !== 'stable')) {
        const focus = focuses.includes('menu') ? 'menu' : focuses.includes('changed') ? 'changed' : 'unknown';
        return pause('Destination focus could not be confirmed.', {
          ...evidence, reason: 'focus', focus,
        });
      }
      if (inspections.some(inlineMenu))
        return pause('Shortcut result uncertain.', { ...evidence, reason: 'menu' });
      // A new marker outside the inventory can leave its text and digest
      // unchanged. The native preflight verified absence before dispatch.
      const overflowChange = inspections.every(view =>
        view.truncated && view.shortcutMatch === selected.expected);
      if (!stableTransition(after, confirmed, search))
        return pause('Unstable result. Expected destination did not remain visible.', evidence);
      if ((result.windowToken != null && result.windowToken !== after.windowToken) ||
          inspections.some(view => view.backend !== live.backend || !shortcutMarker(view, selected.expected)) ||
          ![1, 2].includes(after.candidates) || after.candidates !== confirmed.candidates ||
          (result.candidates !== undefined && result.candidates !== after.candidates) ||
          (after.candidates > 1 && (after.candidates !== 2 || evidence?.foreground !== 'sameProcess')) ||
          after.text !== confirmed.text || after.windowIdentity !== confirmed.windowIdentity ||
          (!overflowChange && screenOf(after, kind).digest === screen.digest && after.text === snapshot.text))
        return pause('Expected destination did not remain visible on a changed screen.', evidence);
      if (selected.input) {
        const detail = await lookupPair();
        const visible = withExtraEdits(confirmed).find(c => '@id:' + c.automationId === selected.input);
        if (blockedWindow(confirmed) || detail?.panelPresent !== true || detail.controlType !== 'Edit' || detail.enabled !== true ||
            (incomplete && (!firstPair || digest(firstPair) !== digest(detail))) ||
            (!visible && !incomplete) ||
            (visible && (visible.role !== 'input' || visible.controlType !== 'Edit' || visible.enabled !== true ||
              sensitiveControl(visible) || !related(goal, visible.name, visible.automationId))) ||
            detail.sensitive !== false || sensitiveControl(detail) || !safe(detail.name) ||
            !related(goal, detail.name, selected.input.slice(4)))
          return pause('Destination input could not be verified.', evidence);
      } else if (search && !arrivedAtSearch(confirmed)) {
        return pause('Destination input could not be verified.', evidence);
      }
    } catch (error) {
      if (error.authRequired) throw error;
      const scans = shortcutEvidence(result?.shortcutEvidence);
      const failure = shortcutEvidence(error.shortcutEvidence);
      // A failed inspection invalidates the earlier foreground and focus.
      return pause('Shortcut outcome uncertain.', scans ? {
        ...scans, reason: failure?.reason ?? (error.focusRequired ? 'windows' : 'scan'),
        foreground: failure?.foreground ?? 'unknown',
        focus: failure?.focus ?? 'unknown',
      } : failure);
    }
    // Preserve the verified window requirement through saved text plans.
    const step = after.candidates === 2
      ? 'shortcut owned ' + selected.key + ' -> ' + selected.expected : selected.selector;
    recordPending();
    steps.push(step);
    observe(after, step);
    history.push({
      from: screen.digest,
      name: selected.name,
      selector: step,
      key: selected.key,
    });
    return { guidance: 'Verified the destination after ' + selected.key + '. ' + shortcutMessage(result.shortcutEvidence),
      more: !search && !selected.input };
  }
  if (keys.length && !selected && !advice.selector && !advice.evidence)
    return ask(
      'If a listed shortcut is visible and matches the intended destination, confirm it below. ' + note,
    );
  if (advice.evidence) {
    const text = [live.text, ...live.controls.map((c) => c.name)].join('\n');
    const matched = text.split('\n').some((s) => s.includes(advice.evidence)) || advice.ocrMatch;
    if (advice.selector) return ask('The model suggested a click and also claimed arrival. ' + note);
    if (!matched || (search && (pending.length || !destinationInput(live, goal))))
      return ask('The destination could not be verified. ' + note);
    return stop('Possible destination found. Verify “' + advice.evidence + '” and add an assertion.');
  }
  if (limit) return stop('Route limit reached. Inspect the current screen.');
  if (!source) return ask('Incomplete screen. ' + note);
  const next = choices.find((c) => c.selector === advice.selector);
  if (!next || !byKey(index || updated, next.selector))
    return ask(
      (keys.length ? 'Review the approved shortcut before sending it. ' : 'No verified navigation choice. ') +
        note,
    );
  const searchAction = searchLabel.test(words(next.name + ' ' + next.automationId).join(' '));
  if (!selected && (['CustomInvoke', 'ReviewedIcon'].includes(next.controlType) ||
      (search && (keys.length || (searchAction &&
        !related(goal, next.name, next.automationId)))))) {
    const review = ask('Confirm this navigation control before invoking it. ' + note);
    if (route?.question) route.question.proposed = next.selector;
    return review;
  }
  if (search && next.controlType === 'ReviewedIcon') {
    const evidence = [next.automationId, ...next.name.split(' · ')].map(label => purpose(goal, label));
    if (evidence.includes('match') && evidence.includes('conflict'))
      return ask('Conflicting navigation labels. Inspect the control before continuing.', false);
  }
  if (next.controlType === 'MenuShortcut' && competingKey(live, next))
    return ask('The menu shortcut is ambiguous. Nothing sent.', false);
  const step = 'click ' + next.selector;
  await driver.step(step, index ? { navigationStamp: snapshot.navigationStamp } : undefined);
  // These commands are bound to one live agent. A plain 'click' would not
  // reproduce their focus, ownership and menu checks on replay.
  const ephemeral = ['MenuShortcut', 'BlankFormLauncher'].includes(next.controlType);
  // Native button activation can release the pin. Revalidate the active
  // owned window and selected group before sampling the full edit inventory.
  const acquired = await driver.snapshot(false);
  const after = search ? await driver.snapshot(true) : acquired;
  if (search) requireValid(acquired.windowToken && acquired.windowToken === after.windowToken,
    'Window changed after navigation.');
  const stable = pinned ? await verifyTransition(driver, after, search) : after;
  if (search) {
    const changed = screenOf(stable).digest !== screen.digest || stable.text !== snapshot.text;
    const arrived = arrivedAtSearch(stable);
    if (!arrived && (!changed || searchAction || destinationInput(stable, goal))) {
      observe(stable);
      pending.length = 0;
      return ask('Destination input could not be verified. Nothing recorded. Inspect the screen.', false);
    }
    pending.push({ before: live, after: stable, step: ephemeral ? undefined : step,
      action: { from: screen.digest, name: next.name, selector: next.selector } });
    if (!arrived)
      return { guidance: 'Opened ' + next.name + '. Checking the next screen.', more: true };
    recordPending();
    return stop('Verified the destination input.');
  }
  if (!ephemeral) steps.push(step);
  observe(after, ephemeral ? undefined : step);
  history.push({ from: screen.digest, name: next.name, selector: next.selector });
  if (screenOf(after, kind).digest === screen.digest && after.text === snapshot.text)
    return ask('No new screen detected after ' + next.name + '. Check the result.', false);
  if (next.controlType === 'BlankFormLauncher')
    return stop('Editor opened. Verify the destination before any further action.');
  return { guidance: 'Opened ' + next.name + '. ' + note, more: true };
}
