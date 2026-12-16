// Runs only in the isolated top frame of an Entra authorize page. No field
// interaction. Unknown markup, multiple matches or a changed document stop here.
(async () => {
  const api = globalThis.browser || chrome;
  const original = location.href;
  if (window.top !== window || document.visibilityState !== 'visible') return;
  const grant = await api.runtime.sendMessage({ action: 'check' });
  if (!grant) return;
  const deadline = Math.min(grant.until, Date.now() + 15000);
  const current = () =>
    location.href === original &&
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    Date.now() < deadline;
  function visible(element) {
    const bounds = element.getBoundingClientRect();
    return (
      bounds.width > 0 &&
      bounds.height > 0 &&
      getComputedStyle(element).visibility === 'visible' &&
      !element.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true],[disabled]')
    );
  }
  function match() {
    if (
      !current() ||
      [
        ...document.querySelectorAll(
          'input:not([type=hidden]),textarea,button[type=submit],#idSIButton9,#idBtn_Accept,.consentPage',
        ),
      ].some(visible)
    )
      return;
    const matches = [];
    for (const tile of document.querySelectorAll('div.table[role="button"],div.tile[role="button"]')) {
      const picker = tile.closest('#tilesHolder, .tile-container, [data-test-id="account-picker"]');
      if (!picker && tile.getAttribute('data-test-id')?.toLowerCase() !== grant.account) continue;
      if (
        !visible(tile) ||
        tile.querySelector('input,textarea,button,a') ||
        ![...tile.querySelectorAll('div,span,small')].some(
          (label) =>
            !label.childElementCount &&
            visible(label) &&
            label.textContent.trim().toLowerCase() === grant.account,
        )
      )
        continue;
      matches.push(tile);
    }
    if (matches.length !== 1) return;
    const tile = matches[0];
    const rect = tile.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (hit && tile.contains(hit)) return tile;
  }
  const sleep = () => new Promise((done) => setTimeout(done, 200));
  let previous;
  while (Date.now() < deadline && location.href === original) {
    const tile = match();
    if (tile && previous === tile) {
      const result = await api.runtime.sendMessage({ action: 'consume', id: grant.id });
      if (result?.once && current() && match() === tile) tile.click();
      return;
    }
    previous = tile;
    await sleep();
  }
})().catch(() => {});
