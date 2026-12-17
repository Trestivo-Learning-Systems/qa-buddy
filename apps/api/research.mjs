import { requireValid as check } from './http.mjs';
function confluenceConfig(env) {
  const site = env.PACK_RESEARCH_CONFLUENCE_SITE,
    email = env.PACK_RESEARCH_CONFLUENCE_EMAIL,
    token = env.PACK_RESEARCH_CONFLUENCE_TOKEN;
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(site || '') || !email || !token) return null;
  return { site, authorization: 'Basic ' + Buffer.from(email + ':' + token).toString('base64') };
}

const words = (s) =>
  new Set(
    String(s)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) || [],
  );
export function rank(items, query) {
  const keys = words(query);
  return items
    .map((item) => {
      const matches = [...words(item.title + ' ' + item.text)].filter((word) => keys.has(word)).length;
      return { ...item, score: matches };
    })
    .filter((item) => item.score)
    .sort((a, b) => b.score - a.score);
}
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const clean = (s) =>
  String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
function safeLink(raw, host) {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      (host && url.hostname !== host && !url.hostname.endsWith('.' + host))
    )
      return;
    return url.origin + url.pathname;
  } catch {}
}

export function providers(env) {
  return {
    confluence: !!(confluenceConfig(env) && /^[\w-]+$/.test(env.PACK_RESEARCH_SPACE_KEY || '')),
    sharepoint: !!(
      env.PACK_GRAPH_SEARCH_TOKEN &&
      /^https:\/\/[a-z0-9-]+\.sharepoint\.com\/sites\/[a-zA-Z0-9_-]+$/.test(env.PACK_SHAREPOINT_SITE || '')
    ),
    web: !!env.PACK_BRAVE_SEARCH_KEY,
  };
}
export function policy(input) {
  const { mode, attempts, topics, vendor, automatic, cache, learn, general } = input;
  check(['offline', 'enterprise', 'connected'].includes(mode), 'Choose a research mode.');
  check(Number.isInteger(attempts) && attempts >= 1 && attempts <= 3, 'Choose one to three searches.');
  check(
    [automatic, cache, learn, general].every((x) => typeof x === 'boolean'),
    'Invalid research settings.',
  );
  check(
    typeof vendor === 'string' && (!vendor || domain.test(vendor)),
    'Enter a vendor hostname without a URL or path.',
  );
  check(
    Array.isArray(topics) &&
      topics.length <= 30 &&
      topics.every((s) => typeof s === 'string' && /^[\p{L}\p{N} ._-]{3,120}$/u.test(s) && s.trim() === s),
    'Use up to 30 approved search phrases without personal information or special characters.',
  );
  check(!general || mode === 'connected', 'General web search requires connected mode.');
  check(input.escalate === undefined || typeof input.escalate === 'boolean', 'Invalid model routing option.');
  return {
    mode,
    attempts,
    topics,
    vendor,
    automatic,
    cache,
    learn,
    general,
    escalate: input.escalate ?? true,
  };
}

// Only administrator-written phrases leave the server. Never copy model, goal, document or screen text to a search API.
export function searches(settings, env, context) {
  const p = providers(env);
  if (!settings.automatic || settings.mode === 'offline') return [];
  const topic = rank(
    settings.topics.map((title) => ({ title, text: '' })),
    context,
  )[0]?.title;
  if (!topic) return [];
  const list = [];
  if (p.confluence) list.push({ source: 'Confluence', topic });
  if (p.sharepoint) list.push({ source: 'SharePoint', topic });
  if (settings.mode === 'connected' && p.web) {
    if (settings.vendor) list.push({ source: 'Vendor', topic, host: settings.vendor });
    if (settings.general) list.push({ source: 'Web', topic });
  }
  return list.slice(0, settings.attempts);
}

export async function lookupSource({ source, topic, host }, env, send = fetch) {
  let url,
    headers = { accept: 'application/json' },
    body,
    parse;
  if (source === 'Confluence') {
    const { site, authorization } = confluenceConfig(env);
    host = new URL(site).hostname;
    url = new URL('/wiki/rest/api/search', site);
    url.searchParams.set(
      'cql',
      'type=page AND space="' + env.PACK_RESEARCH_SPACE_KEY + '" AND text ~ "' + topic + '"',
    );
    url.searchParams.set('limit', '4');
    headers.authorization = authorization;
    parse = (data) =>
      data.results.map((row) => [
        row.title,
        row.excerpt,
        new URL(row.url.replace(/^\/spaces\//, '/wiki/spaces/'), site + '/wiki/').href,
      ]);
  } else if (source === 'SharePoint') {
    url = new URL('https://graph.microsoft.com/v1.0/search/query');
    host = new URL(env.PACK_SHAREPOINT_SITE).hostname;
    headers.authorization = 'Bearer ' + env.PACK_GRAPH_SEARCH_TOKEN;
    headers['content-type'] = 'application/json';
    const request = {
      entityTypes: ['driveItem'],
      query: { queryString: '"' + topic + '" AND path:"' + env.PACK_SHAREPOINT_SITE + '/"' },
      size: 4,
    };
    if (env.PACK_GRAPH_REGION) request.region = env.PACK_GRAPH_REGION;
    body = JSON.stringify({ requests: [request] });
    parse = (data) =>
      data.value.flatMap((v) =>
        v.hitsContainers.flatMap((c) =>
          (c.hits || []).map((h) => [h.resource.name, h.summary, h.resource.webUrl]),
        ),
      );
  } else {
    url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', (host ? 'site:' + host + ' ' : '') + topic);
    url.searchParams.set('count', '5');
    headers['X-Subscription-Token'] = env.PACK_BRAVE_SEARCH_KEY;
    parse = (data) => (data.web?.results || []).map((row) => [row.title, row.description, row.url]);
  }
  const response = await send(url, {
    method: body ? 'POST' : 'GET',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw Error('Search service unavailable');
  const rows = parse(await response.json());
  return rows
    .flatMap(([title, excerpt, raw]) => {
      const link = safeLink(raw, host);
      if (
        !link ||
        !clean(excerpt) ||
        !clean(title) ||
        (source === 'SharePoint' &&
          !link.toLowerCase().startsWith(env.PACK_SHAREPOINT_SITE.toLowerCase() + '/'))
      )
        return [];
      return [{ source, title: clean(title).slice(0, 140), text: clean(excerpt).slice(0, 650), link }];
    })
    .slice(0, 3);
}

// Only use an administrator's manual for exact, unambiguous code mappings.
// The task verifier separately requires the quoted defect on the live screen.
function resolveAdvice(advice, evidence) {
  if (!advice.defect)
    return advice.research?.trim() ? { ...advice, selector: '', action: 'stop', evidence: '' } : advice;
  const code = advice.defect.match(/\b[A-Z]{1,8}[-_]?\d{2,8}\b/i)?.[0];
  if (!code) return advice;
  const categories = new Set();
  for (const item of evidence) {
    if (item.source !== 'Manual') continue;
    for (const line of item.text.split(/[.!?\n]/)) {
      const codes = line.match(/\b[A-Z]{1,8}[-_]?\d{2,8}\b/gi);
      if (codes?.length !== 1 || codes[0].toLowerCase() !== code.toLowerCase()) continue;
      if (
        /\b(unavailable|not available|insufficient|out of stock|no .{0,70} available|fully booked)\b/i.test(
          line,
        )
      )
        categories.add('unavailable');
      if (/\b(not found|does not exist|missing record)\b/i.test(line)) categories.add('missing');
    }
  }
  return categories.size === 1 ? { ...advice, category: [...categories][0] } : advice;
}

export function researcher({ settings, local, env, search, interpret, notices = [], baseline = [] }) {
  const references = [],
    used = new Map();
  const cite = (items) =>
    items.map(({ title, text, link, source }) => {
      let ref = references.find((r) => r.title === title && r.link === link && r.source === source);
      if (!ref) {
        ref = { id: references.length + 1, source, title, link };
        references.push(ref);
      }
      return { id: ref.id, source, title, text: text.slice(0, 800) };
    });
  async function decide(input) {
    const path = (input.route || input.task)?.path || [];
    const context = [input.question, ...path.slice(-2), ...input.controls.map((c) => c.name)].join(' ');
    const relevant = rank(local, context);
    const evidence = cite(relevant.slice(0, 4));
    const expected = baseline[path.length];
    const missing = expected && !input.controls.some((c) => c.selector === expected.selector);
    const prompt = { ...input, changed: !!missing, evidence, previousSteps: baseline.map((s) => s.label) };
    const advice = resolveAdvice(await interpret(prompt), evidence);
    if (
      advice.reviewStopped ||
      !settings.automatic ||
      (!missing &&
        !advice.research &&
        !advice.defect &&
        (advice.selector || advice.evidence || advice.action === 'verify'))
    )
      return advice;
    const obstacle = advice.defect || advice.research || input.question;
    let queries = searches(settings, env, obstacle);
    if (!queries.length) queries = searches(settings, env, input.question);
    if (
      !queries.length &&
      settings.mode !== 'offline' &&
      !notices.includes('No configured search matches this obstacle.')
    )
      notices.push('No configured search matches this obstacle.');
    const remote = [];
    for (const query of queries) {
      const key = JSON.stringify(query);
      if (used.has(key)) {
        remote.push(...used.get(key));
        continue;
      }
      used.set(key, []);
      try {
        const rows = await search(query);
        used.set(key, rows.slice(0, 2));
        remote.push(...used.get(key));
        if (!rows.length) notices.push(query.source + ' returned no references.');
      } catch {
        notices.push(query.source + ' unavailable. Check the server configuration.');
      }
    }
    const extra = rank(local, obstacle)
      .slice(0, 2)
      .filter((r) => !evidence.some((e) => e.text === r.text.slice(0, 800)));
    if (!remote.length && !extra.length) return advice;
    const updated = { ...prompt, evidence: [...evidence, ...cite([...extra, ...remote])], researched: true };
    let revised;
    try {
      revised = await interpret(updated);
    } catch {
      notices.push('Could not interpret research. Review the original screen.');
      return advice;
    }
    // A search result cannot turn a reported application error into a click.
    if (advice.defect) return resolveAdvice({ ...advice, answer: revised.answer }, updated.evidence);
    if (advice.evidence || advice.action === 'verify') return advice;
    return resolveAdvice(revised, updated.evidence);
  }
  return { decide, references, notices };
}
