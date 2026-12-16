import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';

const unsafe =
  /(?:log[-_ ]?out|sign[-_ ]?out|delete|unsubscribe|remove|confirm|pay(?:ment)?|purge|reset|authorize|oauth|transfer|approve|reject|revoke|invite|send|checkout|submit|activate|disable|download|export|buy|destroy|execute|cancel|accept)/i;
export function destination(root, href, label) {
  if (!URL.canParse(href, root)) return null;
  const url = new URL(href, root);
  if (
    url.origin !== new URL(root).origin ||
    url.search ||
    url.username ||
    url.password ||
    !/^\/[a-zA-Z0-9._/-]*(?:#[a-zA-Z0-9._/-]+)?$/.test(url.pathname + url.hash) ||
    unsafe.test(url.pathname + url.hash + ' ' + label) ||
    url.href.length > 500
  )
    return null;
  return url.href;
}
const routeOf = (url) => new URL(url).pathname + new URL(url).hash;

// Use rendered pixels as well as browser hit testing. Do not click transparent overlays or blank regions.
function painted(image, box) {
  const left = Math.max(0, Math.floor(box.x)),
    top = Math.max(0, Math.floor(box.y));
  const right = Math.min(image.width, Math.ceil(box.x + box.w)),
    bottom = Math.min(image.height, Math.ceil(box.y + box.h));
  const first = (top * image.width + left) * 4;
  for (let y = top; y < bottom; y += 2)
    for (let x = left; x < right; x += 2) {
      const i = (image.width * y + x) * 4;
      if ([0, 1, 2].some((c) => Math.abs(image.data[i + c] - image.data[first + c]) > 24)) return true;
    }
  return false;
}

async function inspect(page) {
  const png = await page.screenshot({ animations: 'disabled', scale: 'css', timeout: 4000 });
  const image = PNG.sync.read(png);
  const snapshot = await page.evaluate(() => {
    const short = (value) => (value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const controls = [];
    for (const el of document.querySelectorAll(
      'a[href],button,input,select,textarea,[role=button],[role=link]',
    )) {
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      if (
        !rect.width ||
        !rect.height ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        el.matches('input[type=password], [autocomplete=one-time-code]')
      )
        continue;
      const name = short(
        el.getAttribute('aria-label') ||
          el.labels?.[0]?.innerText ||
          (el.matches('input,textarea,select') ? el.placeholder : el.innerText) ||
          el.querySelector('img')?.alt ||
          el.title,
      );
      const hit = document.elementFromPoint(x, y);
      controls.push({
        name,
        role: el.getAttribute('role') || el.localName,
        href: el.matches('a[href]') ? el.href : null,
        active: Boolean(
          name &&
            hit &&
            el.contains(hit) &&
            el.matches('a[href]:not([download]):not([onclick])') &&
            (!el.target || el.target === '_self') &&
            !el.closest('[role=dialog],dialog,[aria-disabled=true]'),
        ),
        box: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      });
      if (controls.length >= 80) break;
    }
    return {
      heading: short(document.querySelector('h1')?.innerText || document.title),
      controls,
      dialog: Boolean(document.querySelector('dialog[open],[role=dialog]:not([hidden]),[role=alertdialog]')),
    };
  });
  return {
    ...snapshot,
    digest: createHash('sha256').update(png).digest('hex'),
    links: snapshot.controls.filter((c) => c.active && painted(image, c.box)),
  };
}

export async function visualDiscovery(root, limit) {
  const browser = await chromium.launch();
  const screens = [],
    edges = [],
    boundaries = [];
  const queue = [{ url: root, journey: [] }],
    seen = new Set([root]);
  const start = Date.now();
  try {
    while (queue.length && screens.length < limit && Date.now() - start < 60000) {
      const task = queue.shift();
      const ctx = await browser.newContext({
        serviceWorkers: 'block',
        acceptDownloads: false,
        viewport: { width: 1366, height: 800 },
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(4000);
      let allowed = task.from || root;
      try {
        await ctx.routeWebSocket(/.*/, (socket) => socket.close());
        await ctx.route('**/*', async (route) => {
          try {
            const req = route.request(),
              url = new URL(req.url());
            if (
              !['GET', 'HEAD'].includes(req.method()) ||
              url.origin !== new URL(root).origin ||
              url.username ||
              url.password ||
              (req.isNavigationRequest()
                ? req.frame() !== page.mainFrame() || url.href !== allowed.split('#')[0]
                : !['script', 'stylesheet', 'font', 'image'].includes(req.resourceType()) ||
                  unsafe.test(url.pathname))
            )
              return route.abort();
            const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
            if (response.status() >= 300 && response.status() < 400) return route.abort();
            if (
              req.isNavigationRequest() &&
              (!response.ok() || !response.headers()['content-type']?.includes('text/html'))
            )
              return route.abort();
            await route.fulfill({ response });
          } catch {
            await route.abort().catch(() => {});
          }
        });
        await page.goto(allowed, { timeout: 6500 });
        if (task.from) {
          const before = await inspect(page);
          const matches = before.links.filter((link) => link.href === task.url && link.name === task.label);
          if (matches.length !== 1 || before.dialog) throw Error('Review ambiguous navigation');
          const { box } = matches[0];
          const x = box.x + box.w / 2,
            y = box.y + box.h / 2;
          if (
            !(await page.evaluate(
              ({ x, y, url }) => document.elementFromPoint(x, y)?.closest('a')?.href === url,
              { x, y, url: task.url },
            ))
          )
            throw Error('Link moved');
          allowed = task.url;
          await page.mouse.click(x, y);
          await page.waitForURL((url) => url.href === task.url, { waitUntil: 'load' });
        }
        if (page.url() !== task.url) throw Error('Unexpected route');
        const scan = await inspect(page);
        const path = routeOf(task.url);
        screens.push({
          path,
          heading: scan.heading,
          journey: task.journey,
          digest: scan.digest,
          controls: scan.controls.map(({ name, role }) => ({ name, role })),
        });
        if (task.from) {
          const edge = edges.find(
            (e) => e.from === routeOf(task.from) && e.to === path && e.label === task.label,
          );
          if (edge) edge.unverified = false;
        }
        if (scan.dialog) boundaries.push({ from: path, reason: 'Dialog requires a person' });
        for (const link of scan.controls.filter((c) => c.href)) {
          const url = destination(root, link.href, link.name);
          if (!url || scan.dialog || !scan.links.includes(link)) {
            boundaries.push({
              from: path,
              label: link.name,
              reason: 'Restricted, off-screen or not visually actionable',
            });
            continue;
          }
          if (!edges.some((e) => e.from === path && e.to === routeOf(url) && e.label === link.name))
            edges.push({ from: path, to: routeOf(url), label: link.name, unverified: true });
          if (!seen.has(url)) {
            seen.add(url);
            const unique = scan.controls.filter((c) => c.name === link.name).length === 1;
            const journey =
              task.journey && unique && !/[|\r\n{}]/.test(link.name) ? [...task.journey, link.name] : null;
            queue.push({ from: task.url, url, label: link.name, journey });
          }
        }
      } catch {
        boundaries.push({
          from: routeOf(allowed),
          reason: 'Could not verify this screen. Inspect manually.',
        });
        if (!task.from) throw Error('The configured entry screen could not be inspected.');
      } finally {
        await ctx.close();
      }
    }
    return { screens, edges, boundaries, known: [...seen].map(routeOf), durationMs: Date.now() - start };
  } finally {
    await browser.close();
  }
}
