import { createHash } from 'node:crypto';

// Only accept cosmetic wording changes or a small set of equivalent labels.
// An unchanged ID alone cannot establish that a button still does the same thing.
function compatibleName(name) {
  const aliases = [
    ['continue', 'next', 'next step'],
    ['save', 'save changes'],
    ['sign in', 'log in', 'login'],
    ['email', 'email address', 'e-mail'],
    ['search', 'search now'],
    ['back', 'go back'],
  ];
  const clean = name
    .trim()
    .replace(/[.:…]+$/, '')
    .toLowerCase();
  const names = aliases.find((group) => group.includes(clean)) || [clean];
  return new RegExp(
    '^(?:' + names.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')[.:…]*$',
    'i',
  );
}

async function identity(handle) {
  const fields = await handle.evaluate((el) => {
    const attr = el.hasAttribute('data-testid') ? 'data-testid' : 'id';
    const key = el.getAttribute(attr);
    if (
      !key ||
      el.getRootNode() !== document ||
      document.querySelectorAll('[' + attr + '="' + CSS.escape(key) + '"]').length !== 1
    )
      return null;
    if (
      el.matches('input, textarea') &&
      (!['text', 'email', 'search', 'tel', 'url', 'textarea', 'number'].includes(el.type) ||
        /password|one-time-code|cc-/.test(el.autocomplete))
    )
      return null;
    if (!el.matches('a[href],button,input,textarea')) return null;
    return [
      location.href,
      attr,
      key,
      el.localName,
      el.type,
      el.name,
      el.getAttribute('role'),
      el.href,
      el.form?.action,
      el.form?.method,
      el.getAttribute('formaction'),
      el.getAttribute('formmethod'),
    ];
  });
  return fields && createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

// Resolve before acting, pin the element and never retry a dispatched action.
export async function resolveAction(page, exact, name, fill, recovery) {
  const expected = recovery.expected;
  if (expected && !(await exact.count())) {
    try {
      await exact.first().waitFor({ state: 'attached', timeout: 4000 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
    }
  }
  if ((await exact.count()) || !expected) {
    await exact.first().waitFor({ state: 'attached' });
    const matches = await exact.elementHandles();
    if (!matches.length) throw Error('Control changed during lookup.');
    const fingerprint = matches.length === 1 ? await identity(matches[0]) : null;
    if (expected && fingerprint !== expected)
      throw Error('Saved control identity changed or became ambiguous. Review this step.');
    if (!fill && matches.length > 1)
      throw Error(`Ambiguous action. Found ${matches.length} visible controls with this name. Use a unique accessible name.`);
    if (!fingerprint) return fill ? exact : matches[0];
    recovery.observed = fingerprint;
    return matches[0];
  }
  const pattern = compatibleName(name);
  const candidates = fill
    ? page.getByLabel(pattern)
    : page.getByRole('button', { name: pattern }).or(page.getByRole('link', { name: pattern }));
  const matches = await candidates.elementHandles();
  if (
    matches.length !== 1 ||
    !(await matches[0].isVisible()) ||
    !(await matches[0].isEnabled()) ||
    (await identity(matches[0])) !== expected
  )
    throw Error('No unique equivalent control matches the saved identity. Review this step.');
  const label = await matches[0].evaluate((el) =>
    (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.innerText || '').trim().replace(/\s+/g, ' '));
  if (typeof label === 'string' && pattern.test(label) && label.length <= 180 && !/[|{}\r\n]/.test(label))
    recovery.replacement = label;
  recovery.healed = true;
  return matches[0];
}
