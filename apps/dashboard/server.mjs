import { pipeline } from 'node:stream/promises';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.DASHBOARD_PORT ?? 4175);
const API_URL = process.env.PACK_API_URL ?? `http://127.0.0.1:${process.env.API_PORT || 4174}`;
const INDEX = fileURLToPath(new URL('./index.html', import.meta.url));

// Only these browser modules are public. No directory serving.
const modules = new Map([
  ['/node_modules/csv-parse/dist/esm/sync.js', '../../node_modules/csv-parse/dist/esm/sync.js'],
  ['/runner/step-syntax.mjs', '../runner/step-syntax.mjs'],
  ['/zip.min.js', '../../node_modules/@zip.js/zip.js/dist/zip-native.min.js'],
  ['/pdf.min.mjs', '../../node_modules/pdfjs-dist/build/pdf.min.mjs'],
  ['/pdf.worker.min.mjs', '../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs'],
]);

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50*1024*1024) throw Object.assign(Error('Payload too large'), {status:413});
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

  try {
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
    ) {
      res.writeHead(403);
      return res.end();
    }
    if (['/brand-mark.svg', '/trestivo-mark.svg'].includes(url.pathname)) {
      const icon = await readFile(new URL(`.${url.pathname}`, import.meta.url));
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(icon);
    }
    if (/^\/guide\/[a-z-]+\.png$/.test(url.pathname) && req.method === 'GET') {
      const image = await readFile(new URL('.' + url.pathname, import.meta.url)).catch(() => null);
      res.writeHead(image ? 200 : 404, { 'content-type': 'image/png' });
      return res.end(image || undefined);
    }
    if (url.pathname === '/LICENSE' && req.method === 'GET') {
      const license = await readFile(new URL('../../LICENSE', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(license);
    }
    if (/^\/pdf-fonts\/[A-Za-z-]+\.(?:ttf|pfb)$/.test(url.pathname)) {
      const font = new URL(
        '../../node_modules/pdfjs-dist/standard_fonts/' + url.pathname.split('/').at(-1),
        import.meta.url,
      );
      const data = await readFile(font);
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(data);
    }
    if (modules.has(url.pathname)) {
      const parser = await readFile(new URL(modules.get(url.pathname), import.meta.url));
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(parser);
    }
    if (
      [
        '/entry.js',
        '/studio.js',
        '/operations.css',
        '/components.js',
        '/pairing.js',
        '/maintenance.js',
        '/setup-wizard.js',
        '/documents.js',
        '/migration.js',
        '/migration.css',
        '/migration-cases.js',
        '/office.js',
        '/navigation.css',
        '/navigation.js',
        '/library.js',
        '/gaps.js',
        '/advisor.js',
        '/advisor.css',
        '/intelligence.js',
        '/intelligence.css',
        '/style.css',
        '/reports.js',
        '/reports.css',
        '/run.js',
        '/run.css',
        '/exports.js',
        '/decision.js',
        '/beta.css',
        '/breadth.js',
        '/breadth.css',
        '/knowledge.js',
        '/knowledge.css',
      ].includes(url.pathname)
    ) {
      res.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': url.pathname.endsWith('js') ? 'text/javascript' : 'text/css',
      });
      return res.end(await readFile(new URL(`.${url.pathname}`, import.meta.url)));
    }
    // Single ingress: the browser only talks to the dashboard origin.
    if (url.pathname.startsWith('/api/')) {
      const cookie = (req.headers.cookie || '').split(/;\s*/).find(v => v.startsWith('qa_owner_'+new URL(API_URL).port+'='));
      const upstream = await fetch(`${API_URL}${url.pathname}${url.search}`, {
        method: req.method,
        headers: {
          ...(cookie ? {cookie} : {}),
          'content-type': req.headers['content-type'] ?? 'text/plain',
          ...(req.headers.authorization?.startsWith('Basic ')
            ? { authorization: req.headers.authorization }
            : {}),
        },
        body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : await readBody(req),
      });
      if (url.pathname.startsWith('/api/account/') && upstream.headers.has('set-cookie'))
        res.setHeader('set-cookie',upstream.headers.get('set-cookie'));
      if (upstream.headers.has('www-authenticate'))
        res.setHeader('www-authenticate', upstream.headers.get('www-authenticate'));
      if (['/api/downloads/windows.zip', '/api/downloads/macos.zip'].includes(url.pathname) && upstream.ok && upstream.body) {
        for (const name of ['content-disposition', 'content-length', 'x-content-type-options'])
          if (upstream.headers.has(name)) res.setHeader(name, upstream.headers.get(name));
        res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'application/zip' });
        await pipeline(upstream.body, res);
        return;
      }
      res.writeHead(upstream.status, {
        'cache-control': 'no-store',
        'content-type': upstream.headers.get('content-type') ?? 'application/json',
      });
      res.end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }

    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const [html, guide] = await Promise.all([
        readFile(INDEX, 'utf8'),
        readFile(new URL('./guide.html', import.meta.url), 'utf8'),
      ]);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html.replace('<!-- user guide -->', () => guide));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    if (res.headersSent) return res.destroy();
    res.writeHead(err.status || 502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `Upstream unavailable: ${err.message}` }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[dashboard] listening on http://127.0.0.1:${PORT} (api: ${API_URL})`);
});
