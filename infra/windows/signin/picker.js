// Only examine visible account buttons on an approved, focused authorize page.
// No field interaction. Unknown pages and ambiguous selections stay manual.
(async () => {
  if (window.top !== window) return;
  const api = globalThis.browser || chrome;
  const original = location.href;
  const check = () => api.runtime.sendMessage({ action: 'check' });
  let grant = await check();
  if (!grant) return;
  const id = grant.id;
  const deadline = Math.min(grant.until, Date.now() + 30000);
  let last;
  async function note(code) {
    if (last === code) return;
    last = code;
    await api.runtime.sendMessage({ action: 'note', id, code });
  }
  const focused = () => document.visibilityState === 'visible' && document.hasFocus();
  function visible(element) {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      getComputedStyle(element).visibility === 'visible' &&
      !element.closest('[hidden],[inert],[aria-hidden=true]') &&
      (!element.checkVisibility || element.checkVisibility({ opacityProperty: true }))
    );
  }
  const buttons = 'button,[role="button"]';
  const containers =
    '#tilesHolder,.tile-container,#accountPicker,[data-test-id="account-picker"],[data-testid="account-picker"]';
  const normalize = (text) => (text || '').trim().toLowerCase();
  function labelMatches(tile) {
    const refs = tile.getAttribute('aria-labelledby')?.trim();
    const labels = [tile.getAttribute('aria-label'), tile.innerText];
    if (refs) {
      for (const id of refs.split(/\s+/)) {
        const nodes = document.querySelectorAll('#' + CSS.escape(id));
        if (nodes.length !== 1 || !visible(nodes[0])) return false;
        labels.push(nodes[0].innerText);
      }
    }
    const text = labels.map(normalize).join(' ');
    // A complete email in an accessible label can follow a display name.
    // A suffix, prefix or second email must never be treated as the test identity.
    if (/\b(?:remove|forget|delete|accept|consent|allow|approve|sign out|manage)\b/.test(text)) return false;
    const tokens = (s) => s.split(/[\s,;<>()[\]]+/).filter((word) => word.includes('@'));
    const emails = tokens(text);
    return emails.length > 0 && emails.every((email) => email === grant.account);
  }
  const nested = (tile) =>
    tile.closest('a,[role=link]') ||
    tile.parentElement?.closest(buttons) ||
    tile.querySelector('input,textarea,select,button,a,[role=button],[role=link]');
  // External ID can put each button in its own wrapper with no stable ID.
  // Require the same visible chooser heading and the same page region.
  function underPickerHeading(tile, alternative) {
    const region = 'main,[role=main],dialog,[role=dialog],form,[role=region]';
    if (tile.closest(region) !== alternative.closest(region)) return false;
    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')].filter(visible);
    const preceding = (button) =>
      headings.filter((h) => h.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    const heading = preceding(tile);
    if (!heading || heading !== preceding(alternative) || heading.closest(region) !== tile.closest(region))
      return false;
    return [heading.innerText, heading.getAttribute('aria-label')].some((s) =>
      /^(?:pick|choose|select) an account$/.test(normalize(s).replace(/\s+/g, ' ')),
    );
  }
  function state() {
    if (location.href !== original) return { code: 'changed' };
    if (!focused()) return { code: 'focus' };
    if (
      [
        ...document.querySelectorAll(
          'input:not([type=hidden]),textarea,select,[role=textbox],[contenteditable=true],button[type=submit],button:not([type])[form],form button:not([type]),#idSIButton9,#idBtn_Accept,.consentPage',
        ),
      ].some(visible)
    )
      return { code: 'challenge' };
    const candidates = [...document.querySelectorAll(buttons)].filter(visible);
    const other = candidates.filter((item) =>
      [item.innerText, item.getAttribute('aria-label')].some((s) => normalize(s) === 'use another account'),
    );
    // A "Use another account" link may identify the chooser but is never clicked.
    const alternatives = [
      ...new Set([
        ...other,
        ...[...document.querySelectorAll('a,[role=link]')].filter(
          (item) =>
            visible(item) &&
            [item.innerText, item.getAttribute('aria-label')].some(
              (s) => normalize(s) === 'use another account',
            ),
        ),
      ]),
    ];
    const matches = candidates.filter(labelMatches);
    if (matches.length > 1) return { code: 'ambiguous' };
    const [tile] = matches;
    if (!tile) {
      // An inline menu can join the account text and its own label without a space.
      if (candidates.some((item) => nested(item) && normalize(item.innerText).includes(grant.account)))
        return { code: 'nested' };
      if (candidates.some((item) => item.closest(containers)) || other.length) return { code: 'missing' };
      return { code: candidates.length ? 'labels' : 'markup' };
    }
    const recognized =
      tile.closest(containers) ||
      normalize(tile.getAttribute('data-test-id')) === grant.account ||
      other.some(
        (item) =>
          item !== tile &&
          (item.parentElement === tile.parentElement ||
            tile.closest('main,[role=main],[role=list],[role=group]')?.contains(item)),
      ) ||
      (alternatives.length === 1 && alternatives[0] !== tile && underPickerHeading(tile, alternatives[0]));
    // A tile with a secondary menu is not a single safe activation target.
    if (nested(tile)) return { code: 'nested' };
    if (!recognized) return { code: 'container' };
    if (tile.closest('[aria-disabled=true],[disabled]')) return { code: 'blocked' };
    const rect = tile.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit && tile.contains(hit) ? { tile } : { code: 'blocked' };
  }
  const sleep = () => new Promise((done) => setTimeout(done, 200));
  try {
    let previous;
    while (Date.now() < deadline) {
      if (location.href !== original) return await note('changed');
      if (grant.waiting && focused()) {
        const refreshed = await check();
        if (refreshed?.id !== id) return;
        grant = refreshed;
        if (grant.waiting) {
          await sleep();
          continue;
        }
        last = undefined;
      }
      const { tile, code } = grant.waiting ? { code: 'focus' } : state();
      if (code) {
        await note(code);
        if (['challenge', 'ambiguous', 'changed'].includes(code)) return;
      }
      if (tile && previous !== tile) await note('ready');
      if (tile && previous === tile) {
        const result = await api.runtime.sendMessage({ action: 'consume', id });
        // Browser tab activity can lag the document's focus flags. Only retry
        // observation if the background explicitly confirms no grant was used.
        if (result?.waiting) {
          previous = undefined;
          await sleep();
          continue;
        }
        if (!result?.once) return;
        if (Date.now() >= deadline || state().tile !== tile) return await note('cancelled');
        tile.click();
        return await note('clicked');
      }
      previous = tile;
      await sleep();
    }
    await note('timeout');
  } catch {
    await note('failed');
  }
})().catch(() => {});
