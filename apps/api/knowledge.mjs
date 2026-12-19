import { isDeepStrictEqual } from 'node:util';
import { exitMigration, hasExitStep } from '../runner/step-syntax.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { requireValid } from './http.mjs';
import { coveragePreview, learn, planSafety, settings, validatePlan, verifyTabPlan } from './planner.mjs';

// Retain file journals for older installations. The first API write imports
// that target into the shared database without changing the original file.
const directory = process.env.PACK_KNOWLEDGE_DIR || 'data/knowledge';
const keyFor = (target) => createHash('sha256').update(String(target)).digest('hex').slice(0, 24);
const fileFor = (target) => join(directory, `${keyFor(target)}.json`);
const digest = (value) => createHash('sha256').update(value).digest('hex');

// The API uses one shared journal. File-only tooling can still use a separate directory.
let pool;
export function shareKnowledge(database) {
  pool = database;
}
const revision = Symbol('revision');
async function read(target) {
  if (pool) {
    const { rows } = await pool.query('SELECT version,journal FROM learning_journals WHERE target=$1', [
      target,
    ]);
    if (rows.length) return { ...rows[0].journal, [revision]: rows[0].version };
  }
  const value = await readFile(fileFor(target), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return value ? JSON.parse(value) : { target, versions: [], approved: null };
}

async function save(target, journal) {
  if (pool) {
    const result = journal[revision]
      ? await pool.query(
          'UPDATE learning_journals SET journal=$2,version=version+1 WHERE target=$1 AND version=$3',
          [target, journal, journal[revision]],
        )
      : await pool.query(
          'INSERT INTO learning_journals(target,version,journal) VALUES ($1,1,$2) ON CONFLICT DO NOTHING',
          [target, journal],
        );
    requireValid(
      result.rowCount === 1,
      'Another engineer updated this knowledge. Refresh before saving.',
      409,
    );
    return;
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = fileFor(target);
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(journal, null, 2), { mode: 0o600 });
  await rename(temp, file);
}

function redact(value) {
  return String(value || '')
    .replace(
      /\b(password|token|secret|api[_ -]?key)\s*[=:]\s*[^\s|]+/gi,
      (_match, name) => `${name}= [redacted]`,
    )
    .slice(0, 16000);
}

function changed(previous, next) {
  if (!previous) return { added: next.split('\n').filter(Boolean), removed: [] };
  const before = new Set(previous.split('\n').filter(Boolean));
  const after = new Set(next.split('\n').filter(Boolean));
  return {
    added: [...after].filter((line) => !before.has(line)),
    removed: [...before].filter((line) => !after.has(line)),
  };
}

function requirementMap(docs, script) {
  const requirements = String(docs || '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 64);
  const checks = script
    .split('\n')
    .filter(Boolean)
    .map((title) => ({ id: digest(title).slice(0, 12), title }));
  // Reviewed iterations can differ only in the final row number.
  const exitPlan = hasExitStep(script);
  return requirements.map((requirement, index) => ({
    id: digest(`${index}:${requirement}`).slice(0, 12),
    requirement,
    checks: exitPlan || hasExitStep(requirement)
      ? checks.filter(check => check.title.trim() === requirement)
      : checks.filter(check => check.title.toLowerCase().includes(requirement.toLowerCase().slice(0, 36))),
  }));
}

async function boundedExplore(target, maxPages) {
  const browser = await chromium.launch().catch(() => {
    throw Error('Cannot launch Chromium. Run npm run install:browsers.');
  });
  try {
    const root = new URL(target);
    const queue = [{ address: root.href, journey: [] }];
    const visited = new Set();
    const notes = [];
    const scenarios = [];
    while (queue.length && visited.size < maxPages) {
      const { address, journey } = queue.shift();
      if (visited.has(address)) continue;
      visited.add(address);
      const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1366, height: 800 } });
      page.setDefaultTimeout(3000);
      await page.route('**/*', async (route) => {
        try {
          const request = route.request();
          const location = new URL(request.url());
          if (
            !['GET', 'HEAD'].includes(request.method()) ||
            location.origin !== root.origin ||
            location.username ||
            location.password
          )
            return route.abort();
          if (request.isNavigationRequest() && request.url() !== address) return route.abort();
          const result = await route.fetch({ maxRedirects: 0, timeout: 10000 });
          if (result.status() >= 300 && result.status() < 400) return route.abort();
          return route.fulfill({ response: result });
        } catch {
          return route.abort();
        }
      });
      const response = await page.goto(address, { timeout: 12000 }).catch(() => null);
      requireValid(response?.ok(), `Page unavailable (${response?.status() || 'no response'}).`, 502);
      const snapshot = await page.locator('body').ariaSnapshot();
      const headings = await page.getByRole('heading').allInnerTexts();
      const controls = await page.locator('a,button,input:not([type=hidden])').evaluateAll((elements) =>
        elements.slice(0, 24).map((element) => ({
          name: (
            element.getAttribute('aria-label') ||
            element.textContent ||
            element.getAttribute('placeholder') ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim(),
          tag: element.tagName.toLowerCase(),
          href: element.getAttribute('href'),
          disabled: element.matches(':disabled'),
        })),
      );
      const pageName = new URL(address).pathname || '/';
      notes.push(`Page ${pageName}\n${snapshot.slice(0, 5000)}`);
      headings
        .filter(Boolean)
        .slice(0, 6)
        .forEach((heading) => {
          const assertion = `see ${heading.replaceAll('|', ' ').trim()}`;
          scenarios.push([...journey.map((name) => `click ${name}`), assertion].join(' | '));
        });
      controls
        .filter((item) => item.name && !item.disabled)
        .forEach((item) => {
          const step = item.tag === 'button' ? `available ${item.name}` : `see ${item.name}`;
          if (!item.name.includes('|') && step.length <= 250)
            scenarios.push([...journey.map((name) => 'click ' + name), step].join(' | '));
          if (item.tag === 'a' && item.href) {
            if (!URL.canParse(item.href, address)) return;
            const next = new URL(item.href, address);
            if (
              next.origin === root.origin &&
              !next.hash &&
              !next.search &&
              !next.username &&
              !next.password &&
              !/logout|sign[-_]?out|remove|delete|unsubscribe/i.test(next.pathname) &&
              !visited.has(next.href) &&
              journey.length < 7 &&
              queue.length < maxPages * 8
            )
              queue.push({
                address: next.href,
                journey: [...journey, item.name.replaceAll('|', ' ').trim()],
              });
          }
        });
      await page.close();
    }
    return {
      evidence: notes.join('\n\n').slice(0, 16000),
      script: [...new Set(scenarios)].slice(0, 16).join('\n'),
      pages: visited.size,
    };
  } finally {
    await browser.close();
  }
}

export async function getKnowledge({ target }) {
  requireValid(typeof target === 'string' && target, 'Choose an application.');
  const journal = await read(target);
  return {
    target,
    approved: journal.approved,
    versions: journal.versions.map(({ evidence, ...version }) => version),
  };
}

export async function learnSystem(input) {
  const { target, source, profiles } = settings(input);
  requireValid(
    input.agent === 'Local',
    'System learning runs locally. Select the Local planner or disable system learning.',
  );
  requireValid(['docs', 'explore'].includes(source), 'Learn from documentation or a bounded exploration.');
  const maxPages = Number(input.maxPages ?? 1);
  requireValid(Number.isInteger(maxPages) && maxPages >= 1 && maxPages <= 3, 'Explore one to three pages.');
  const targetUrl = target.startsWith('app:') ? undefined : target;
  const learned =
    source === 'explore' && targetUrl
      ? await boundedExplore(targetUrl, maxPages)
      : await learn({ ...input, agent: 'Local', source, docs: redact(input.docs) });
  requireValid(
    learned.script.trim(),
    'No safe, observable checks were found. Add requirements or narrow the target.',
  );
  const journal = await read(target);
  const prior = journal.versions.at(-1);
  const migration = exitMigration(learned.script, input.migration);
  requireValid(migration !== null, 'Migration evidence must match the learning draft.');
  const identity = `${target}\n${learned.evidence}\n${learned.script}`;
  const version = {
    id: digest(migration ? identity + '\n' + JSON.stringify(migration) : identity),
    ...(migration ? { migration } : {}),
    capturedAt: new Date().toISOString(),
    source,
    maxPages,
    evidence: redact(learned.evidence),
    script: learned.script,
    coverage: coveragePreview(learned.script, input.mode, target, input.profiles || []),
    safety: planSafety(learned.script),
    requirements: requirementMap(source === 'docs' ? redact(input.docs) : '', learned.script),
    changes: changed(prior?.script, learned.script),
    approved: false,
  };
  if (!journal.versions.some((item) => item.id === version.id)) journal.versions.push(version);
  journal.versions = journal.versions.slice(-30);
  await save(target, journal);
  return { version: { ...version, evidence: undefined }, approved: journal.approved };
}

export async function approveKnowledge({ target, version, plan, mode = 'both', profiles = [], execution, migration }) {
  requireValid(typeof target === 'string' && target, 'Choose an application.');
  const journal = await read(target);
  const selected = journal.versions.find((item) => item.id === version);
  requireValid(selected, 'That learning version is no longer available.', 404);
  requireValid(typeof plan === 'string' && plan.trim(), 'Review a plan before approving knowledge.');
  await verifyTabPlan(target, plan, mode);
  validatePlan(plan, mode, target, profiles, execution);
  const reviewed = exitMigration(plan, migration ?? selected.migration);
  requireValid(reviewed !== null && (!selected.migration || isDeepStrictEqual(reviewed, selected.migration)),
    'Migration evidence must match the learning draft.');
  const approved = {
    ...(reviewed ? { migration: reviewed } : {}),
    version: selected.id,
    approvedAt: new Date().toISOString(),
    planDigest: digest(plan),
    sourceDigest: digest(selected.evidence),
    requirements: requirementMap(selected.requirements.map((item) => item.requirement).join('\n'), plan),
  };
  // Capture readiness alongside validation. Verification can change while save awaits I/O.
  const result = { approved, coverage: coveragePreview(plan, mode, target, profiles), safety: planSafety(plan) };
  selected.approved = true;
  selected.approvedScript = plan;
  selected.approvedAt = approved.approvedAt;
  journal.approved = approved;
  await save(target, journal);
  return result;
}

export async function verifyKnowledge({ target, knowledge, plan, migration }) {
  if (!knowledge) return null;
  const journal = await read(target);
  requireValid(
    journal.approved && journal.approved.version === knowledge.version,
    'The approved learning version changed. Review it again.',
    409,
  );
  requireValid(
    journal.approved.planDigest === digest(plan),
    'The reviewed plan changed. Approve the updated plan again.',
    409,
  );
  requireValid(isDeepStrictEqual(journal.approved.migration, migration),
    'Migration evidence changed. Review the learning draft again.', 409);
  return journal.approved;
}
