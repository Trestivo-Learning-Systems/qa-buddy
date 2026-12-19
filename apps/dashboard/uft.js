import { delimitedRows } from './documents.js';
import { validStep } from '../runner/step-syntax.mjs';

const sensitiveIdentifier = /pass|token|secret|credential|otp|key|(?:one[_.-]?time|verification|authenticator|recovery|security|2fa|mfa)[_.-]?code/i;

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
  const ids = new Map();
  for (const obj of doc.getElementsByTagNameNS('*', 'Object')) {
    const props = [...obj.getElementsByTagNameNS('*', 'Property')].filter(
      (p) => p.parentElement?.parentElement === obj && /^automation ?id$/i.test(p.getAttribute('Name')),
    );
    const key = obj.getAttribute('Name')?.toLowerCase();
    const value = props[0]?.firstElementChild;
    if (key && props.length)
      ids.set(
        key,
        ids.has(key) ||
          props.length !== 1 ||
          value?.localName !== 'Value' ||
          value.getAttribute('RegularExpression') === 'true'
          ? null
          : value.textContent,
      );
  }
  if (!ids.size) throw Error();
  return ids;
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

const windowPrefix = /^(?:Window|WpfWindow|SwfWindow)\("(?:[^"]|"")+"\)/i;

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
        let withAt;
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
          if (line.length > 4096) {
            gap('Statement too long');
            continue;
          }
          if (/^With\b/i.test(line)) {
            const target = line.replace(/^With\s+/i, '');
            if (withAt) gap('Unsupported nested With. Use fully qualified window calls.');
            else if (windowPrefix.exec(target)?.[0] !== target)
              gap('Unsupported With target. Map a single literal window.');
            else withAt = at;
            continue;
          }
          if (/^End\s+With$/i.test(line)) {
            if (!withAt) gap('Unmatched End With. Add a matching With window.');
            withAt = undefined;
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
                gap('Unsupported repository. Export XML with AutomationId.');
              }
            continue;
          }
          // Window names are not runner selectors. Both forms use the same control resolver.
          const control = line.replace(windowPrefix, '');
          const op =
            /^\.(WinButton|WinEdit|WinObject|WinStatic|WpfButton|WpfEdit|WpfObject|SwfButton|SwfEdit|SwfObject|SwfTab)\("([^"]+)"\)\.(Click|Set\s+.+|CheckProperty\s+"([^"]+)"\s*,\s*(.+))$/i.exec(
              control,
            );
          if (line.startsWith('.') && !withAt) {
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
          const [, kind, obj, method, property, expression] = op;
          const checkpoint = /^CheckProperty\b/i.test(method);
          blockedCheckpoint = checkpoint;
          const tab = /^SwfTab$/i.test(kind);
          let operation = 'exact-name';
          if (checkpoint) {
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
          const direct = /^automation ?id:=(\w[\w.-]*)$/i.exec(obj);
          const matches = [...loaded]
            .filter(visible)
            .map((path) => repos.get(path))
            .filter((r) => r.has(obj.toLowerCase()));
          const id = direct?.[1] ?? (matches.length === 1 && matches[0].get(obj.toLowerCase()));
          if (
            typeof id !== 'string' ||
            !/^[\w.-]{1,80}$/.test(id) ||
            /password|secret|token|passcode/i.test(id) ||
            (operation !== 'exact-name' && sensitiveIdentifier.test(id))
          ) {
            gap('Missing, ambiguous or sensitive control. Map a unique non-sensitive AutomationId.');
            continue;
          }
          let step;
          if (/^click$/i.test(method)) step = 'click @id:' + id;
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
            step = (fill ? 'fill ' : operation + ' ') + '@id:' + id + ' = ' + value;
          }
          if (!validStep(step, { kind: 'windows' })) gap('Invalid Windows step');
          else {
            blockedCheckpoint = checkpoint && gaps.length > 0;
            steps.push(step);
            record(trace, at + ' ' + step);
          }
        }
        if (withAt) record(gaps, withAt + ' — Missing End With. Close the block in this action.');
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
