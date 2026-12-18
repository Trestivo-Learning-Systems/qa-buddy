import { delimitedRows } from './documents.js';
import { validStep } from '../runner/step-syntax.mjs';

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

export async function readUft(files, approvedCsv) {
  if (files.length > 3000 || files.reduce((s, f) => s + f.size, 0) > 100 * 1024 * 1024)
    throw Error('Choose a UFT project up to 100 MB and 3,000 files.');
  const assets = new Map(),
    actions = new Map(),
    repos = new Map();
  for (const file of files) {
    const path = file.webkitRelativePath.split('/').slice(1).join('/');
    if (path.length > 512 || !path || /(^|\/)\.\.?(\/|$)|[\\\x00-\x1f]/.test(path))
      throw Error('Invalid project path.');
    const key = path.toLowerCase();
    if (assets.has(key)) throw Error('Duplicate UFT path.');
    assets.set(key, file);
    const match = /^(.+)\/script\.mts$/i.exec(path);
    if (!match) continue;
    if (file.size > 1024 * 1024) throw Error(path + ' exceeds 1 MB.');
    let lines;
    try {
      lines = (await decode(file)).split('\n');
    } catch {
      throw Error(path + ': invalid script encoding.');
    }
    actions.set(match[1].toLowerCase(), { path, lines });
  }
  const root = actions.get('action0');
  if (
    !root?.lines.some((l) =>
      /^\s*(RunAction\b|RepositoriesCollection\.Add\b|(?:Window|WpfWindow)\()/i.test(l),
    )
  )
    throw Error('Choose the UFT test folder containing Action0/Script.mts with UFT statements.');
  let rows = [{}];
  if (approvedCsv) {
    if (approvedCsv.size > 102400) throw Error('Use a synthetic CSV under 100 KB.');
    const [header, ...data] = delimitedRows(await decode(approvedCsv), ',');
    if (
      !data.length ||
      data.length > 100 ||
      new Set(header).size !== header.length ||
      header.some((h) => !/^[a-z]\w*$/i.test(h) || /pass|token|secret|credential|otp|key/i.test(h))
    )
      throw Error('Use 1–100 synthetic rows with unique, non-secret column names.');
    rows = data.map((values) => Object.fromEntries(header.map((h, i) => [h, values[i]])));
  }
  let budget = 50000;
  const cases = [];
  for (const [index, row] of rows.entries()) {
    const steps = [],
      trace = [],
      gaps = [],
      active = new Set(),
      loaded = new Set();
    async function visit(key, param) {
      const { path, lines } = actions.get(key);
      active.add(key);
      for (const [i, raw] of lines.entries()) {
        if (--budget < 0) throw Error('Split this project into smaller workflows.');
        const line = raw.trim(),
          at = path + ':' + (i + 1);
        if (!line || /^('|Rem(?:\s|$)|Option Explicit$)/i.test(line)) continue;
        const gap = (reason) => gaps.push(at + ' — ' + reason);
        if (line.length > 4096) {
          gap('Statement too long');
          continue;
        }
        const data = (expr) => {
          const col = /^DataTable\("(\w+)"(?:,\s*dtGlobalSheet)?\)$/i.exec(expr);
          return col && Object.hasOwn(row, col[1])
            ? row[col[1]]
            : /^Parameter\("Input"\)$/i.test(expr)
              ? param
              : undefined;
        };
        const call = /^RunAction\s+"([^"]+)"(?:,\s*oneIteration(?:,\s*(.+))?)?$/i.exec(line);
        if (call) {
          const child = call[1].replaceAll('\\', '/').toLowerCase();
          trace.push(at + ' RunAction');
          const arg = call[2] && data(call[2]);
          if (!actions.has(child)) gap('Missing action or unresolved action alias');
          else if (active.has(child) || active.size > 24) gap('Recursive or excessive action nesting');
          else if (call[2] && !arg) gap('Unresolved action parameter');
          else await visit(child, arg);
          continue;
        }
        const add = /^RepositoriesCollection\.Add\s+"([^"]+)"$/i.exec(line);
        if (add) {
          const ref = add[1].replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
          const file = /\.tsr$/i.test(ref) ? (assets.get(ref + '.xml') ?? assets.get(ref)) : assets.get(ref);
          if (!file) gap('Missing object repository');
          else
            try {
              if (file.size > 2e6) throw Error();
              if (repos.get(ref) === null) throw Error();
              if (!repos.has(ref)) repos.set(ref, repository(await decode(file)));
              loaded.add(repos.get(ref));
              trace.push(at + ' Repository');
            } catch {
              repos.set(ref, null);
              gap('Unsupported repository. Export XML with AutomationId.');
            }
          continue;
        }
        const op =
          /^(?:Window|WpfWindow)\("[^"]+"\)\.(WinButton|WinEdit|WinObject|WinStatic|WpfButton|WpfEdit|WpfObject)\("([^"]+)"\)\.(Click|Set\s+.+|CheckProperty\s+"(?:name|acc_name)",\s*.+)$/i.exec(
            line,
          );
        if (!op) {
          gap('Unsupported statement or dynamic dependency');
          continue;
        }
        const [, kind, obj, method] = op;
        const direct = /^automation ?id:=(\w[\w.-]*)$/i.exec(obj);
        const matches = [...loaded].filter((r) => r.has(obj.toLowerCase()));
        const id = direct?.[1] ?? (matches.length === 1 && matches[0].get(obj.toLowerCase()));
        if (
          typeof id !== 'string' ||
          !/^[\w.-]{1,80}$/.test(id) ||
          /password|secret|token|passcode/i.test(id)
        ) {
          gap('Missing, ambiguous or sensitive control');
          continue;
        }
        let step;
        if (/^click$/i.test(method)) step = 'click @id:' + id;
        else {
          const fill = /^set\s/i.test(method);
          const value = data(method.replace(/^(?:set\s+|CheckProperty\s+"(?:name|acc_name)",\s*)/i, ''));
          if (!value || !/^[\w.-][\w .-]{0,98}$/.test(value) || (fill && !/Edit$/i.test(kind))) {
            gap('Bind approved synthetic data. Literal or unsupported value withheld.');
            continue;
          }
          step = (fill ? 'fill ' : 'exact-name ') + '@id:' + id + ' = ' + value;
        }
        if (!validStep(step, { kind: 'windows' })) gap('Invalid Windows step');
        else {
          steps.push(step);
          trace.push(at + ' ' + step);
        }
      }
      active.delete(key);
    }
    await visit('action0');
    if (!steps.at(-1)?.startsWith('exact-name ')) gaps.push(root.path + ' — Missing final exact checkpoint');
    cases.push({
      source: root.path + ' · row ' + (index + 1),
      title: 'UFT Windows workflow',
      steps: trace.join('\n'),
      expected: steps.filter((s) => s.startsWith('exact-name ')).join('\n'),
      script: gaps.length ? '' : steps.join(' | '),
      migrationGap: gaps.join('\n'),
      sourceMap: trace.join('\n'),
    });
  }
  return { cases, warnings: [] };
}
