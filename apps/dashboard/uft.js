import { delimitedRows } from './documents.js';
import { sensitiveIdentifier, validStep } from '../runner/step-syntax.mjs';

async function decode(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
}

// Resolve only the exported description property. Never evaluate a repository expression.
function repository(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error();
  const entries = new Map();
  const ancestors = new WeakMap();
  const objects = [];
  let hierarchical = false;
  for (const obj of doc.getElementsByTagNameNS('*', 'Object')) {
    const key = obj.getAttribute('Name')?.toLowerCase();
    // XML wrappers such as ChildObjects do not add a scope. Keep even
    // unnamed ancestors so an unknown level cannot disappear from the path.
    let owner = obj.parentElement;
    while (owner && !ancestors.has(owner)) owner = owner.parentElement;
    const parent = ancestors.get(owner);
    if (parent) hierarchical = true;
    const entry = { key, parent, id: undefined };
    objects.push(entry);
    ancestors.set(obj, entry);
    if (!key) continue;
    entries.set(key, entries.has(key) ? null : entry);
  }
  // A misplaced ID is an invalid mapping, never permission to use the pin
  // alone. Attribute each property to its nearest object, even in a tree.
  for (const prop of doc.getElementsByTagNameNS('*', 'Property')) {
    if (!/^automation ?id$/i.test(prop.getAttribute('Name')?.trim())) continue;
    let owner = prop.parentElement;
    while (owner && !ancestors.has(owner)) owner = owner.parentElement;
    const entry = ancestors.get(owner);
    if (!entry) throw Error();
    const value = prop.firstElementChild;
    if (
      entry.id !== undefined ||
      prop.parentElement.localName !== 'Description' ||
      prop.parentElement.parentElement !== owner ||
      !/^automation ?id$/i.test(prop.getAttribute('Name')) ||
      value?.localName !== 'Value' ||
      value.nextElementSibling ||
      // Element navigation skips text and CDATA beside the literal.
      Array.prototype.some.call(prop.childNodes, node =>
        (node.nodeType === 3 || node.nodeType === 4) && /[^\t\n\r ]/.test(node.nodeValue)) ||
      value.childNodes.length !== 1 ||
      ![3, 4].includes(value.firstChild.nodeType) || // Text or CDATA only.
      (value.hasAttribute('RegularExpression') &&
        !/^(false|0)$/i.test(value.getAttribute('RegularExpression')))
    ) entry.id = null;
    else entry.id = value.firstChild.nodeValue;
  }
  // Sensitivity depends on the operation and selector. Check it when the
  // mapping is used, independently of unrelated entries in the export.
  if (![...entries.values()].some(entry =>
    typeof entry?.id === 'string' && /^[\w.-]{1,80}$/.test(entry.id)
  )) throw Error();
  // Index physical paths independently of names, including unnamed and
  // duplicate objects. An ID only identifies a sibling within its parent.
  const pathNames = new Map();
  if (hierarchical) {
    for (const entry of objects) {
      // A pin-only selector searches the entire pinned subtree. Count
      // collisions even below unnamed or unmapped intermediate objects.
      if (!entry.parent && entry.id === undefined) entry.pinIds = new Map();
      else if (entry.parent?.pinIds) {
        const ids = entry.parent.pinIds;
        entry.pinIds = ids;
        if (typeof entry.id === 'string') ids.set(entry.id, ids.has(entry.id) ? null : entry);
      }
      if (typeof entry.id !== 'string' || !/^[\w.-]{1,80}$/.test(entry.id)) continue;
      if (entry.parent && !entry.parent.path) continue;
      const path = (entry.parent?.path ?? '') + '/' + entry.id;
      // Allow a final control below the deepest supported window.
      if (path.split('/').length > maxWindows + 2) continue;
      entry.path = path;
      pathNames.set(path, pathNames.has(path) ? null : entry.key || null);
    }
  }
  return {
    pathNames,
    has: (key) => entries.has(key),
    pinName(key, id) {
      const root = entries.get(key);
      const match = root?.pinIds?.get(id);
      if (match === undefined) return undefined;
      return match?.parent === root ? match.key || null : null;
    },
    resolve(key, windows, windowNames) {
      const entry = entries.get(key);
      if (!entry) return null;
      // Flat exports supply independent IDs. A tree must match all the
      // way to its root, including when a script mixes names and literal IDs.
      if (hierarchical) {
        let parent = entry.parent;
        if (windows.length === 1 && windows[0].id === undefined) {
          const root = entries.get(windows[0].label.toLowerCase());
          return root && !root.parent && root === parent && root.pinIds?.get(entry.id) === entry
            ? entry.id : null;
        }
        for (let i = windows.length - 1; i >= 0; i--) {
          const { label, id } = windows[i];
          if (!parent?.path || entries.get(parent.key) !== parent || parent.id !== id)
            return null;
          if (!literalId.test(label) && parent.key !== label.toLowerCase()) return null;
          if (windowNames.has(parent.path) && windowNames.get(parent.path) !== parent.key) return null;
          parent = parent.parent;
        }
        if (parent) return null;
        // Only a complete match can establish names for later actions.
        for (parent = entry.parent; parent; parent = parent.parent)
          windowNames.set(parent.path, parent.key);
      }
      return entry.id;
    },
  };
}

function actionNames(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || !['Action', 'ActionInfo'].includes(root.tagName)) return [];
  return ['Name', 'ActionName', 'LogicalName']
    .map((attribute) => root.getAttribute(attribute)?.trim().toLowerCase())
    .filter(Boolean);
}

const workflowLimit = 50000;

function statement(raw) {
  raw = raw.trim();
  if (raw.length > 4096) return raw;
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    // Doubled quotes toggle twice, keeping the rest of the literal quoted.
    if (raw[i] === '"') quoted = !quoted;
    else if (!quoted && raw[i] === "'") return raw.slice(0, i).trim();
  }
  return raw;
}

const maxWindows = 8;
const literalId = /^automation ?id:=(\w[\w.-]*)$/i;
const windowPrefix = /^(?:Window|WpfWindow|SwfWindow)\("((?:[^"]|"")+)"\)/i;
const mapWindows = 'Map each window and control to a unique non-sensitive AutomationId using literal descriptions or repository XML, starting at the pinned window.';

function sameRoot(a, b) {
  // A literal can confirm an exact ID, but an ID cannot establish that
  // two different repository names refer to the same pinned window.
  return a.id === b.id && (a.label.toLowerCase() === b.label.toLowerCase() ||
    (typeof a.id === 'string' && (literalId.test(a.label) || literalId.test(b.label))));
}

function windowPath(text, parent, mappedId) {
  const relative = text.startsWith('.');
  const windows = relative ? parent?.slice() : [];
  if (!windows) return {};
  let rest = relative ? text.slice(1) : text;
  for (;;) {
    const match = windowPrefix.exec(rest);
    if (!match) break;
    if (windows.length >= maxWindows) return { excessive: true };
    // Bind once, including missing and ambiguous mappings. A later repository
    // load can supply new controls but cannot change an open With target.
    const label = match[1].replaceAll('""', '"');
    windows.push({ label, id: mappedId(label, windows) });
    rest = rest.slice(match[0].length);
    if (!rest) return { windows, control: '' };
    if (!rest.startsWith('.')) return {};
    rest = rest.slice(1);
  }
  return windows.length ? { windows, control: '.' + rest } : {};
}

function checkpointCall(line) {
  // Ignore literal content, including doubled quotes and unterminated strings.
  const shape = line.replace(/"(?:[^"]|"")*(?:"|$)/g, '""');
  return /^(?:Call\s+)?\.?\w+(?:\([^()]*\))?(?:\.\w+(?:\([^()]*\))?)*\.CheckProperty\b/i.test(shape);
}

function unsupported(line) {
  // Only report known syntax. Never include arbitrary identifiers or arguments.
  const flow = /^(If|ElseIf|Else|End\s+If|While|Wend|Wait|RunAction)\b/i.exec(line);
  if (flow) {
    if (/^Wait$/i.test(flow[1])) return 'Unsupported Wait. Map to a reviewed readiness check.';
    if (/^RunAction$/i.test(flow[1])) return 'Unsupported RunAction. Map a static action and oneIteration input.';
    const condition = /^If\s+\.?(?:Dialog\("(?:[^"]|"")*"\)\.Exist\b)/i.test(line)
      ? ' Dialog.Exist'
      : '';
    return 'Unsupported ' + flow[1] + condition + '. Map each path to a separate linear workflow.';
  }
  const shape = line.replace(/\("(?:[^"]|"")*"\)/g, '').replace(/^\./, '');
  const control = /^(Dialog\.WinButton\.Click|(?:SwfCheckBox|SwfRadioButton|SwfComboBox|SwfObject|SwfEdit|SwfButton|SwfTab)\.(?:Set|Select|Type|CheckProperty|Click))\b/i.exec(shape);
  if (control)
    return 'Unsupported statement ' + control[1] + '. Map to a reviewed Windows operation and AutomationId.';
  return 'Unsupported statement or dynamic dependency. Map a static control call or action.';
}

async function readScript(action) {
  if (action.script) return action.script;
  if (action.file.size > 1024 * 1024) return { error: 'Script exceeds 1 MB' };
  try {
    const text = await decode(action.file);
    action.script = { lines: text.split('\n', workflowLimit + 1).map(statement) };
  } catch {
    action.script = { error: 'Invalid script encoding or unreadable file' };
  }
  return action.script;
}

// Descriptors are data. Only look up selected Script.mts files owned by this project.
async function readDescriptor(file, project, root, actions, owner, addAlias) {
  const source = file.webkitRelativePath.split('/').slice(1).join('/');
  if (file.size > 1024 * 1024) return source + ' — descriptor exceeds 1 MB';
  let text;
  try {
    text = await decode(file);
  } catch {
    return source + ' — invalid descriptor encoding';
  }
  let active = false;
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || /^[;#]/.test(line)) continue;
    const at = source + ':' + (i + 1);
    if (line.length > 4096) return at + ' — descriptor line too long';
    const section = /^\[([^\]]+)\]\s*(?:[;#].*)?$/.exec(line);
    const eq = line.indexOf('=');
    if (section) {
      // A numbered comment can also look like a bracketed alias. Never
      // treat the following section as actions or fall back to a folder.
      if (active && eq >= 0) {
        const label = section[1].trim();
        for (const alias of new Set([label, '[' + label + ']', line.slice(0, eq).trim()])) {
          if (alias && !/["\x00-\x1f]/.test(alias))
            addAlias(project, alias, null, {
              source: at,
              problem: 'Blocked ambiguous .usr section or alias',
            });
        }
      }
      active = section[1].trim().toLowerCase() === 'actions';
      continue;
    }
    if (!active) continue;
    if (eq < 1) {
      if (line.startsWith('[')) active = false;
      continue;
    }
    const name = line.slice(0, eq).trim();
    if (!name || /["\x00-\x1f]/.test(name)) return at + ' — invalid .usr action name';
    const path = line
      .slice(eq + 1)
      .trim()
      .replace(/^"([^"]+)"$/, '$1')
      .replaceAll('\\', '/')
      .replace(/^\.\//, '');
    const parts = path.split('/');
    const valid =
      parts.length >= 2 &&
      parts.pop().toLowerCase() === 'script.mts' &&
      parts.every(
        (part) =>
          part && part.trim() === part && !/[:\x00-\x1f"]/.test(part) && part !== '.' && part !== '..',
      );
    const key = (project ? project + '/' : '') + parts.join('/').toLowerCase();
    const problem = !valid
      ? 'Invalid or unsafe .usr action path'
      : owner(key) !== root
        ? 'Out-of-project .usr action target'
        : !actions.has(key)
          ? 'Missing .usr action target'
          : null;
    const bracket = /^\[([^\]]+)\]$/.exec(name);
    for (const alias of new Set([name, bracket?.[1].trim()].filter(Boolean)))
      addAlias(project, alias, problem ? null : key, {
        source: at + ' automatic alias',
        problem,
        descriptor: true,
      });
  }
}

function projectFor(root) {
  return root.key === 'action0' ? '' : root.key.slice(0, -'/action0'.length);
}

// Only split between complete supported expressions. A sheet argument can contain a comma.
function bindInputs(input, names, data) {
  const args = new Map();
  if (!input) return names ? null : args;
  const order = names ?? ['input'];
  const token = /(DataTable\("\w+"(?:,\s*dtGlobalSheet)?\)|Parameter\("\w+"\))\s*(,\s*|$)/iy;
  for (const [index, name] of order.entries()) {
    const match = token.exec(input);
    if (!match || Boolean(match[2]) !== (index < order.length - 1)) return null;
    const value = data(match[1]);
    if (!value) return null;
    args.set(name, value);
  }
  return args;
}

function reviewedOrder(parameters) {
  if (!Array.isArray(parameters) || !parameters.length) return null;
  const order = new Set();
  for (const name of parameters) {
    if (typeof name !== 'string' || !/^[a-z]\w*$/i.test(name)) return null;
    order.add(name.toLowerCase());
  }
  return order.size === parameters.length ? [...order] : null;
}

function qualified(name) {
  // A preceding qualifier can itself end in ']' before the final suffix.
  return typeof name === 'string' && /\S\s*\[[^\[\]]+\]$/.test(name);
}

export async function readUft(files, approvedCsv, reviewedAliases = {}, literalBindings = '') {
  const bindings = new Map();
  for (const line of literalBindings.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^(.+\/Script\.mts:[1-9]\d*)\s*=\s*([a-z]\w*)$/i.exec(line.trim());
    if (!match || bindings.has(match[1]))
      throw Error('Use one unique Script.mts path and line = synthetic column per binding.');
    bindings.set(match[1], match[2]);
  }
  if (files.length > 3000 || files.reduce((s, f) => s + f.size, 0) > 100 * 1024 * 1024)
    throw Error('Choose a UFT project up to 100 MB and 3,000 files.');
  const assets = new Map(),
    actions = new Map(),
    selectedActions = new Map(),
    repos = new Map();
  const folder = files[0]?.webkitRelativePath.split('/')[0];
  for (const file of files) {
    const selectedPath = file.webkitRelativePath;
    const path = selectedPath.split('/').slice(1).join('/');
    if (!folder || !selectedPath.startsWith(folder + '/')) throw Error('Choose a single UFT folder.');
    if (path.length > 512 || !path || /(^|\/)\.\.?(\/|$)|[\\\x00-\x1f]/.test(path))
      throw Error('Invalid project path.');
    const key = path.toLowerCase();
    if (assets.has(key)) throw Error('Duplicate UFT path.');
    assets.set(key, file);
    const match = /^(.+)\/script\.mts$/i.exec(path);
    if (!match) continue;
    const actionKey = match[1].toLowerCase();
    const selectedKey = selectedPath.replace(/\/script\.mts$/i, '').toLowerCase();
    actions.set(actionKey, { key: actionKey, path, file });
    selectedActions.set(selectedKey, actionKey);
  }
  const roots = [...actions.values()].filter((action) => /(^|\/)action0$/.test(action.key));
  let recognized = false;
  for (const root of roots) {
    const { lines, error } = await readScript(root);
    if (
      error ||
      lines.length > workflowLimit ||
      lines.some((line) =>
        /^(RunAction\b|RepositoriesCollection\.Add\b|With\b|End\s+With\b|Wait\b|If\s+\.?Dialog\(|While\b|Wend\b|\.?Dialog\(|\.(?:Swf|Win|Wpf)\w+\(|(?:Window|WpfWindow|SwfWindow)\()/i.test(line),
      )
    ) {
      recognized = true;
      break;
    }
  }
  if (!recognized)
    throw Error('Choose the UFT test folder containing Action0/Script.mts with UFT statements.');
  if (!reviewedAliases || typeof reviewedAliases !== 'object' || Array.isArray(reviewedAliases))
    throw Error('Use reviewed action aliases as an object.');
  const projects = new Map(roots.map((root) => [projectFor(root), root]));
  function owner(key) {
    let dir = key;
    while (dir.includes('/')) {
      dir = dir.slice(0, dir.lastIndexOf('/'));
      if (projects.has(dir)) return projects.get(dir);
    }
    return key.startsWith('shared/') ? undefined : projects.get('');
  }
  const shared = (key) => !owner(key) && key.startsWith('shared/');
  const aliases = new Map(roots.map((root) => [projectFor(root), new Map()]));
  const sharedAliases = new Map();
  const provenance = new Map();
  const numberedActionNames = new Map();
  // Signatures belong to actions. A null order marks invalid or conflicting reviews.
  const inputOrders = new Map();
  const descriptorErrors = new Map();
  const addAlias = (project, alias, key, { source, problem, descriptor } = {}) => {
    if (typeof alias !== 'string' || !alias || alias.length > 4096 || /["\x00-\x1f]/.test(alias))
      throw Error('Invalid action alias.');
    const names = project == null ? sharedAliases : aliases.get(project);
    const normalized = alias.replaceAll('\\', '/').toLowerCase();
    if (!names.has(normalized)) names.set(normalized, new Set());
    const targets = names.get(normalized);
    targets.add(key);
    if (descriptor && key && /(?:^|\/)action\d+$/.test(key)) {
      if (!numberedActionNames.has(key)) numberedActionNames.set(key, new Set());
      numberedActionNames.get(key).add(normalized);
    }
    if (!provenance.has(targets)) provenance.set(targets, []);
    provenance.get(targets).push({
      source: source ?? 'reviewed alias',
      reviewed: !source,
      problem,
      descriptor,
    });
  };
  const metadataNames = new Map();
  for (const [key, file] of assets) {
    const metadata = /^(.*)\/actioninfo(?:\.xml)?$/i.exec(key);
    if (!metadata || !actions.has(metadata[1])) continue;
    const action = actions.get(metadata[1]);
    const root = owner(action.key);
    if ((!root && !shared(action.key)) || file.size > 1024 * 1024) continue;
    if (!metadataNames.has(action.key)) metadataNames.set(action.key, new Set());
    const names = metadataNames.get(action.key);
    const xml = await decode(file).catch(() => '');
    if (xml) {
      try {
        for (const name of actionNames(xml)) {
          if (name.length > 4096 || /["\x00-\x1f]/.test(name)) action.invalidMetadata = true;
          else names.add(name.replaceAll('\\', '/'));
        }
      } catch {
        action.invalidMetadata = true;
      }
    }
  }
  for (const [key, names] of metadataNames) {
    const root = owner(key);
    const project = root ? projectFor(root) : null;
    for (const name of names) addAlias(project, name, key, { source: 'ActionInfo metadata' });
  }
  for (const [path, file] of assets) {
    if (!path.endsWith('.usr')) continue;
    const project = path.split('/').slice(0, -1).join('/');
    const root = projects.get(project);
    if (!root) continue;
    const error = await readDescriptor(file, project, root, actions, owner, addAlias);
    if (error) descriptorErrors.set(root, error);
  }
  const warnings = [];
  const selectedFolder = folder.toLowerCase() + '/';
  for (const [path, names] of Object.entries(reviewedAliases)) {
    if (
      !Array.isArray(names) ||
      names.some((entry) => typeof entry !== 'string' && (!entry || typeof entry.name !== 'string'))
    )
      throw Error('Use reviewed aliases with ordered input names.');
    if (
      !path ||
      /[\\\x00-\x1f]/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      path !== path.trim()
    ) {
      if (!names.length || !names.every((entry) => qualified(entry.name ?? entry)))
        throw Error('Use project-relative action paths and alias arrays.');
      for (const entry of names) addAlias(null, entry.name ?? entry, null);
      continue;
    }
    const full = path.toLowerCase();
    const key = selectedActions.get(full);
    const relative = full.startsWith(selectedFolder) ? full.slice(selectedFolder.length) : null;
    const targetRoot = relative && owner(relative);
    if (!key)
      warnings.push('A reviewed alias points to a missing action. Check the selected folder and path.');
    if (!relative || (!targetRoot && !shared(relative))) {
      if (key) warnings.push('Choose an action inside a project or the shared folder.');
      // An unscoped mapping must block that name, including a direct folder
      // match. Other names and workflows remain available for review.
      for (const entry of names) addAlias(null, entry.name ?? entry, null);
      continue;
    }
    // Preserve an unresolved target in its own scope. Never silently fall back
    // to another folder with the same logical name.
    for (const entry of names) {
      if (key && typeof entry !== 'string') {
        const order = reviewedOrder(entry.parameters);
        const previous = inputOrders.get(key);
        if (previous === undefined) inputOrders.set(key, order);
        else if (previous && previous.join() !== order?.join()) inputOrders.set(key, null);
      }
      addAlias(targetRoot ? projectFor(targetRoot) : null, entry.name ?? entry, key ?? null);
    }
  }
  let rows = [{}];
  if (approvedCsv) {
    if (approvedCsv.size > 102400) throw Error('Use a synthetic CSV under 100 KB.');
    const [header, ...data] = delimitedRows(await decode(approvedCsv), ',');
    if (
      !data.length ||
      data.length > 100 ||
      new Set(header).size !== header.length ||
      header.some((h) => !/^[a-z]\w*$/i.test(h) || sensitiveIdentifier.test(h))
    )
      throw Error('Use 1–100 synthetic rows with unique, non-secret column names.');
    rows = data.map((values) => Object.fromEntries(header.map((h, i) => [h, values[i]])));
  }
  const count = roots.length * rows.length;
  if (count > 1000) throw Error('Split the UFT import into at most 1,000 scenarios.');
  // Reserve each row its own share so the first project cannot starve later ones.
  const workShare = Math.min(workflowLimit, Math.floor(200000 / count));
  const outputShare = Math.min(1000000, Math.floor(3500000 / count));
  const cases = [];
  for (const root of roots)
    for (const [index, row] of rows.entries()) {
      const steps = [],
        trace = [],
        gaps = [],
        active = new Set(),
        loaded = new Set();
      let budget = workShare;
      let output = 0;
      const record = (list, line) => {
        output += line.length + 1;
        list.push(line);
      };
      let blockedCheckpoint = false,
        dependencyBlocked = false;
      // RunAction shares the runner pin, but each action owns its With stack.
      // Even without a repository mapping, distinct labels cannot share one pin.
      let workflowRoot, firstUnscoped;
      // A unique runtime match cannot distinguish two logical windows that
      // collapse to the same path. Keep names across End With and RunAction.
      const windowNames = new Map();
      const controlNames = new Map();
      function conflictingChild(windows) {
        let path = '';
        for (const [index, { label, id }] of windows.entries()) {
          if (!id || !/^[\w.-]{1,80}$/.test(id)) break;
          path += '/' + id;
          // Literal references neither establish nor erase a logical name.
          if (!index || literalId.test(label)) continue;
          const name = label.toLowerCase();
          if (windowNames.has(path) && windowNames.get(path) !== name) return true;
          windowNames.set(path, name);
        }
        return false;
      }
      const childConflict = 'Conflicting child window names. ' + mapWindows;
      async function visit(key, param, caller) {
        const action = actions.get(key);
        // A shared action has no access to its caller's private action or repository namespace.
        const scope = owner(key);
        const project = scope ? projectFor(scope) : 'shared';
        const visible = (path) => shared(path) || (!!scope && owner(path) === scope);
        const { path } = action;
        const { lines, error } = action.invalidMetadata
          ? { error: 'Invalid action metadata. Review the action name.' }
          : await readScript(action);
        if (error) {
          dependencyBlocked = true;
          record(gaps, (caller ? caller + ' — ' : '') + path + ':1 — ' + error);
          return;
        }
        active.add(key);
        const blocks = [];
        // A late mapping can verify the pin for a single window. Keep the
        // original path intact: it cannot prove previously bound ancestry.
        function effectiveRoot(root) {
          if (root.id !== undefined) return root;
          const id = mappedId(root.label, []);
          return id === undefined ? root : { ...root, id };
        }
        function reconcileMappings() {
          // Add and RunAction can both expand the visible repositories. Recheck
          // bound names against their original ancestry without rebinding them
          // or mutating a root shared with an earlier operation.
          for (const { windows } of blocks) {
            if (!windows) continue;
            for (const [index, { label, id }] of windows.entries()) {
              if (typeof id === 'string' && !literalId.test(label) &&
                  mappedId(label, windows.slice(0, index)) !== id) {
                windows[index] = { label, id: null };
              }
            }
          }
          if (!workflowRoot || workflowRoot.id !== undefined) return;
          workflowRoot = effectiveRoot(workflowRoot);
          if (workflowRoot.id !== undefined && firstUnscoped) {
            record(gaps, firstUnscoped + ' — Window mapping loaded after this step. Load a unique root AutomationId before the first control operation.');
          }
        }
        // Check every enclosing root so an intervening literal With cannot
        // hide a conflicting logical name.
        const conflictsWithBlock = root => blocks.some(block =>
          block.windows && !sameRoot(effectiveRoot(root), effectiveRoot(block.windows[0])));
        let overflow = 0;
        const visibleRepositories = () => [...loaded].filter(visible).map(path => repos.get(path));
        // Check every prefix through the control, even for literal IDs
        // and repositories loaded after the With target was bound.
        function ambiguousPath(parts) {
          const repositories = visibleRepositories();
          const resolved = [];
          let path = '';
          for (const [index, { label, id }] of parts.entries()) {
            path += '/' + id;
            // A literal still refers to the name bound before a later
            // repository load, even when every segment is an ID.
            const control = index === parts.length - 1;
            const names = control ? controlNames : windowNames;
            const key = control ? '@scope:' + path.slice(1) : path;
            const literal = literalId.test(label);
            let name = literal ? names.get(key) : label.toLowerCase();
            for (const repo of repositories) {
              const mapped = repo?.pathNames.get(path);
              if (mapped === undefined) continue;
              if (!mapped || (name && name !== mapped)) return true;
              name = mapped;
            }
            if (literal && name) resolved.push([names, key, name]);
          }
          // A shared action may not see the caller's repository. Retain
          // its evidence only after every prefix agrees.
          for (const [names, key, name] of resolved) names.set(key, name);
          return false;
        }
        function ambiguousPin(root, obj, id) {
          // A flat export can supply the ID while a tree identifies its
          // owner under the pin. Both must describe the same control.
          let name = literalId.test(obj) ? controlNames.get('@id:' + id) : obj.toLowerCase();
          for (const repo of visibleRepositories()) {
            const mapped = repo?.pinName(root.label.toLowerCase(), id);
            if (mapped === undefined) continue;
            if (!mapped || (name && name !== mapped)) return true;
            name = mapped;
          }
          if (literalId.test(obj) && name) controlNames.set('@id:' + id, name);
          return false;
        }
        function mappedId(obj, windows) {
          const direct = literalId.exec(obj);
          if (direct) return direct[1];
          const key = obj.toLowerCase();
          const repositories = visibleRepositories();
          // A rejected export cannot establish that a logical root is unmapped.
          if (repositories.includes(null)) return null;
          const matches = repositories.filter((repo) => repo.has(key));
          if (matches.length > 1) return null;
          const id = matches[0]?.resolve(key, windows, windowNames);
          return id === undefined && obj.includes(':=') ? null : id;
        }
        reconcileMappings();
        for (const [i, line] of lines.entries()) {
          const at = path + ':' + (i + 1);
          if (--budget < 0 || output > outputShare) {
            budget = -1;
            // Discard partial output so an excessive expansion cannot fill the queue.
            steps.length = trace.length = gaps.length = 0;
            dependencyBlocked = true;
            blockedCheckpoint = false;
            gaps.push(at + ' — Workflow limit exceeded. Split this workflow into smaller tests.');
            return;
          }
          if (!line || /^('|Rem(?:\s|$)|Option Explicit$)/i.test(line)) continue;
          const gap = (reason) => record(gaps, at + ' — ' + reason);
          const parent = overflow ? null : blocks.at(-1)?.windows;
          if (/^With\b/i.test(line)) {
            if (blocks.length >= maxWindows) {
              if (!overflow) gap('With nesting exceeds ' + maxWindows + ' levels.');
              overflow++;
              continue;
            }
            const target = line.length <= 4096 ? line.replace(/^With\s+/i, '') : '';
            const parsed = windowPath(target, parent, mappedId);
            // An absolute With starts over at the root. It cannot switch the runner's pin.
            const differentRoot = parsed.windows && conflictsWithBlock(parsed.windows[0]);
            const conflict = parsed.control === '' && !differentRoot && conflictingChild(parsed.windows);
            const windows = parsed.control === '' && !differentRoot && !conflict ? parsed.windows : null;
            blocks.push({ at, windows });
            if (parsed.excessive) gap('Window path exceeds ' + maxWindows + ' levels.');
            else if (differentRoot) gap('Different window root. Map a separate workflow to that pinned window.');
            else if (conflict) gap(childConflict);
            else if (!windows) gap('Unsupported With target. ' + mapWindows);
            continue;
          }
          if (line.length > 4096) {
            gap('Statement too long');
            continue;
          }
          if (/^End\s+With$/i.test(line)) {
            if (overflow) overflow--;
            else if (!blocks.pop()) gap('Unmatched End With. Add a matching With window.');
            continue;
          }
          const data = (expr) => {
            const col = /^DataTable\("(\w+)"(?:,\s*dtGlobalSheet)?\)$/i.exec(expr);
            if (col && Object.hasOwn(row, col[1])) return row[col[1]];
            const input = /^Parameter\("(\w+)"\)$/i.exec(expr);
            return input && param?.get(input[1].toLowerCase());
          };
          const call = /^RunAction\s+"([^"]+)"(?:,\s*oneIteration(?:,\s*(.+))?)?$/i.exec(line);
          if (call) {
            const child = call[1].replaceAll('\\', '/').toLowerCase();
            record(trace, at + ' RunAction');
            const local = scope ? aliases.get(project)?.get(child) : null;
            const common = sharedAliases.get(child);
            const relative = project ? project + '/' + child : child;
            const direct = [relative, selectedActions.get(child), child].filter(
              (key) => key && actions.has(key) && visible(key),
            );
            const explicitPath = child.includes('/') && direct.length > 0;
            // A local review can establish a missing alias, but cannot resolve a
            // descriptor collision. Keep all ordinary candidates for ambiguity checks.
            const localSources = provenance.get(local) ?? [];
            const hasDescriptor = localSources.some((entry) => entry.descriptor);
            const external =
              !explicitPath &&
              qualified(child) &&
              (hasDescriptor
                ? [...local].some((key) => numberedActionNames.get(key)?.size > 1)
                : !localSources.some((entry) => entry.reviewed));
            let localConflict = false;
            const candidates = new Set(external ? [] : local);
            let reviewedShared = false;
            for (const key of common ?? []) candidates.add(key);
            let issue;
            const sources = [];
            for (const set of [local, common]) {
              for (const entry of provenance.get(set) ?? []) {
                const { source, problem } = entry;
                if (external && set === local && !entry.descriptor) localConflict = true;
                if (set === common && entry.reviewed) reviewedShared = true;
                sources.push(source);
                record(trace, at + ' mapped via ' + source);
                if (problem) issue = problem + ' at ' + source;
                if (output > outputShare) break;
              }
            }
            if (issue) {
              dependencyBlocked = true;
              gap(issue);
              continue;
            }
            for (const key of direct) candidates.add(key);
            const context = sources.length ? ' Mapped via ' + sources.join(', ') : '';
            const target = candidates.size === 1 ? [...candidates][0] : null;
            if (external && (localConflict || local?.size > 1 || !reviewedShared || !target || !shared(target))) {
              dependencyBlocked = true;
              const reason = localConflict || local?.size > 1 || candidates.size > 1
                ? 'Ambiguous external action.'
                : 'Unresolved external action.';
              gap(reason + ' Supply one reviewed alias to a selected top-level Shared action.' + context);
              continue;
            }
            const declared = metadataNames.get(target);
            if (candidates.size > 1 || (declared?.size > 1 && declared.has(child))) {
              dependencyBlocked = true;
              gap('Ambiguous reviewed action alias or conflicting action metadata. ' + sources.join(', '));
            } else if (!target) {
              dependencyBlocked = true;
              gap('Missing action or unresolved action alias');
            } else if (active.has(target) || active.size > 24) {
              dependencyBlocked = true;
              gap('Recursive or excessive action nesting' + context);
            } else {
              const order = inputOrders.get(target);
              const inputs = order === null ? null : bindInputs(call[2], order, data);
              if (!inputs) {
                dependencyBlocked = true;
                gap('Unresolved action parameter. Supply unique reviewed input names (letters, digits or underscores, starting with a letter) in declaration order after | and matching synthetic DataTable values. Literals withheld.' + context);
              } else await visit(target, inputs, at);
            }
            if (budget < 0) return;
            reconcileMappings();
            continue;
          }
          const add = /^RepositoriesCollection\.Add\s+"([^"]+)"$/i.exec(line);
          if (add) {
            const ref = add[1].replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
            const actionDir = key.split('/').slice(0, -1).join('/');
            const paths = [
              ...new Set([actionDir && actionDir + '/' + ref, project && project + '/' + ref, ref]),
            ]
              .filter((path) => path && visible(path))
              .map((path) => (/\.tsr$/i.test(path) && assets.has(path + '.xml') ? path + '.xml' : path))
              .filter((path) => assets.has(path));
            const file = paths.length === 1 ? assets.get(paths[0]) : null;
            if (!file)
              gap(
                paths.length > 1
                  ? 'Ambiguous object repository in project scope'
                  : 'Missing object repository in project scope',
              );
            else
              try {
                if (file.size > 2e6) throw Error();
                const repositoryKey = paths[0];
                if (repos.get(repositoryKey) === null) throw Error();
                if (!repos.has(repositoryKey)) repos.set(repositoryKey, repository(await decode(file)));
                loaded.add(repositoryKey);
                record(trace, at + ' Repository');
              } catch {
                repos.set(paths[0], null);
                loaded.add(paths[0]);
                gap('Unsupported repository. Export XML with AutomationId.');
              }
            reconcileMappings();
            continue;
          }
          const { windows, control = line, excessive } = windowPath(line, parent, mappedId);
          if (excessive || (line.startsWith('.') && blocks.length && !parent)) {
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap(excessive ? 'Window path exceeds ' + maxWindows + ' levels.' :
              'Unresolved With scope. ' + mapWindows);
            continue;
          }
          const state = /^\.(SwfComboBox|SwfCheckBox|SwfRadioButton)\("([^"]+)"\)\.(.+)$/i.exec(control);
          const op = state ||
            /^\.(WinButton|WinEdit|WinObject|WinStatic|WpfButton|WpfEdit|WpfObject|SwfButton|SwfEdit|SwfObject|SwfTab)\("([^"]+)"\)\.(Click|Set\s+.+|CheckProperty\s+"([^"]+)"\s*,\s*(.+))$/i.exec(
              control,
            );
          if (line.startsWith('.') && !blocks.length) {
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap('Relative call outside With. Qualify the window or add a With block.' +
              (op ? '' : ' ' + unsupported(line)));
            continue;
          }
          if (!op) {
            if (/^RunAction\b/i.test(line)) dependencyBlocked = true;
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap(unsupported(control));
            continue;
          }
          const root = effectiveRoot(windows[0]);
          const rootId = root.id;
          // A pin-only operation did not verify the ancestor ID. A later
          // mapping can describe that window, but cannot prove a child path
          // shares the root used by the earlier operation.
          if (firstUnscoped && windows.length > 1 && typeof windows[0].id === 'string') {
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap('Different window root cannot be ruled out. ' + mapWindows +
              ' Load the repository before the first control operation.');
            continue;
          }
          // A qualified literal inside a named With still has to agree
          // with the logical root established by earlier operations.
          const operationRoot = effectiveRoot(blocks.find(block => block.windows && !literalId.test(block.windows[0].label))
            ?.windows[0] ?? root);
          const namedRoot = typeof rootId === 'string' && !literalId.test(operationRoot.label);
          const rootPath = '/' + rootId;
          if (conflictsWithBlock(windows[0]) ||
              (namedRoot && windowNames.has(rootPath) &&
                windowNames.get(rootPath) !== operationRoot.label.toLowerCase()) ||
              (workflowRoot && !sameRoot(operationRoot, workflowRoot))) {
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap('Different window root. Map a separate workflow to that pinned window.');
            continue;
          }
          if (conflictingChild(windows)) {
            if (checkpointCall(line)) blockedCheckpoint = true;
            gap(childConflict);
            continue;
          }
          if (namedRoot) windowNames.set(rootPath, operationRoot.label.toLowerCase());
          if (!workflowRoot || literalId.test(workflowRoot.label)) workflowRoot = operationRoot;
          const [, kind, obj, method, property, expression] = op;
          const checkpoint = /^CheckProperty\b/i.test(method);
          blockedCheckpoint = checkpoint;
          const tab = /^SwfTab$/i.test(kind);
          let operation = 'exact-name';
          let desired;
          if (state) {
            const radio = /^SwfRadioButton$/i.test(kind);
            const combo = /^SwfComboBox$/i.test(kind);
            operation = radio ? 'set-radio' : combo ? 'select-item' : 'set-check';
            const argument = (combo ? /^Select\s+(.+)$/i : /^Set\s+(.+)$/i).exec(method);
            desired = radio ? (/^Set$/i.test(method) && 'ON') : argument && data(argument[1]);
            if (typeof desired !== 'string' || (combo ? !/^[\w.-][\w .-]{0,98}$/.test(desired) : !/^(ON|OFF)$/i.test(desired))) {
              gap(unsupported(control) + ' Use synthetic item data, ON/OFF data or argument-free radio Set.');
              continue;
            }
            if (!combo) desired = desired.toUpperCase();
          } else if (checkpoint) {
            if (/^SwfButton$/i.test(kind) && /^text$/i.test(property)) operation = 'exact-button-text';
            else if (tab && /^selection$/i.test(property)) operation = 'exact-tab-selection';
            else if (tab || !/^(name|acc_name)$/i.test(property)) {
              gap('Unsupported property. ' + unsupported(control));
              continue;
            }
          } else if (tab) {
            gap(unsupported(control));
            continue;
          }
          const selectorWindows = windows.length === 1 ? [root] : windows;
          const scoped = selectorWindows.length > 1 || selectorWindows[0].id !== undefined;
          const id = mappedId(obj, selectorWindows);
          if (state && !id) {
            gap(unsupported(control) + ' Map a unique non-sensitive AutomationId.');
            continue;
          }
          let selector = '@id:' + id;
          if (scoped) {
            const parts = [...selectorWindows, { label: obj, id }];
            const pathIds = parts.map(part => part.id);
            if (pathIds.some((part) => !part || !/^[\w.-]{1,80}$/.test(part) || sensitiveIdentifier.test(part)) ||
                ambiguousPath(parts)) {
              gap('Missing, sensitive or ambiguous ' + (windows.length > 1 ? 'nested ' : '') + 'mapping. ' + mapWindows);
              continue;
            }
            selector = '@scope:' + pathIds.join('/');
          }
          if (
            typeof id !== 'string' ||
            (!scoped && ambiguousPin(root, obj, id)) ||
            !/^[\w.-]{1,80}$/.test(id) ||
            /password|secret|token|passcode/i.test(id) ||
            (operation !== 'exact-name' && sensitiveIdentifier.test(id))
          ) {
            gap('Missing, ambiguous or sensitive control. Map a unique non-sensitive AutomationId.');
            continue;
          }
          // Flat exports have no parent links. Compare the full selectors
          // established by the script, including across action boundaries.
          if (!literalId.test(obj)) {
            const name = obj.toLowerCase();
            if (controlNames.has(selector) && controlNames.get(selector) !== name) {
              gap('Conflicting control names. ' + mapWindows);
              continue;
            }
            controlNames.set(selector, name);
          }
          let step;
          if (state) step = operation + ' ' + selector + ' = ' + desired;
          else if (/^click$/i.test(method)) step = 'click ' + selector;
          else {
            const fill = /^set\s/i.test(method);
            const literal = checkpoint && operation !== 'exact-name' && /^"(?:[^"]|"")*"$/.test(expression);
            const column = bindings.get(at);
            const value = literal
              ? column && Object.hasOwn(row, column) && row[column]
              : data(fill ? method.replace(/^set\s+/i, '') : expression);
            if (fill && !/Edit$/i.test(kind)) {
              gap(unsupported(control));
              continue;
            }
            if (typeof value !== 'string' || !/^[\w.-][\w .-]{0,98}$/.test(value)) {
              gap((checkpoint ? 'Unbound checkpoint data. ' : '') +
                (literal ? 'Bind this source line to a synthetic CSV column. ' :
                  'Bind approved synthetic data via DataTable or Parameter using reviewed RunAction input names in declaration order. ') +
                'Literal or unsupported value withheld.');
              continue;
            }
            step = (fill ? 'fill ' : operation + ' ') + selector + ' = ' + value;
          }
          if (!validStep(step, { kind: 'windows' }))
            gap(selector.startsWith('@scope:') ? 'Use shorter mapped IDs and values to fit 250 characters.' : 'Invalid Windows step');
          else {
            blockedCheckpoint = checkpoint && gaps.length > 0;
            if (!scoped) firstUnscoped ??= at;
            steps.push(step);
            record(trace, at + ' ' + step);
          }
        }
        for (const block of blocks) record(gaps, block.at + ' — Missing End With. Close the block in this action.');
        active.delete(key);
      }
      if (descriptorErrors.has(root)) {
        dependencyBlocked = true;
        record(gaps, descriptorErrors.get(root));
      } else await visit(root.key);
      if (blockedCheckpoint) gaps.push(root.path + ' — Unreachable final exact checkpoint');
      else if (dependencyBlocked)
        gaps.push(root.path + ' — Final checkpoint unknown until action dependencies are resolved');
      else if (!steps.at(-1)?.startsWith('exact-'))
        gaps.push(root.path + ' — Missing final exact checkpoint');
      const item = {
        source: root.path + ' · row ' + (index + 1),
        title: 'UFT Windows workflow',
        steps: trace.join('\n'),
        expected: steps.filter((s) => s.startsWith('exact-')).join('\n'),
        script: gaps.length ? '' : steps.join(' | '),
        migrationGap: gaps.join('\n'),
        sourceMap: trace.join('\n'),
      };
      if (JSON.stringify(item).length > outputShare) {
        item.steps = item.expected = item.script = item.sourceMap = '';
        item.migrationGap =
          root.path + ':1 — Workflow output limit exceeded. Split this import into smaller batches.';
      }
      cases.push(item);
    }
  return { cases, warnings: [...new Set(warnings)] };
}
