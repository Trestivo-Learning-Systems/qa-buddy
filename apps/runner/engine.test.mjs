import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { matchTemplate } from './visual.mjs';
import { openSession } from './engine.mjs';

function image(width, height, pixels) {
  const png = new PNG({ width, height });
  png.data.set(pixels);
  return PNG.sync.write(png);
}
test('template matching finds a solid template', async (t) => {
  const red = [255, 0, 0, 255];
  const clear = [0, 0, 0, 255];
  const scene = image(4, 3, [
    ...clear,
    ...clear,
    ...clear,
    ...clear,
    ...clear,
    ...red,
    ...red,
    ...clear,
    ...clear,
    ...red,
    ...red,
    ...clear,
  ]);
  const template = image(2, 2, [...red, ...red, ...red, ...red]);
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-template-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = dir + '/t.png';
  await writeFile(file, template);
  assert.deepEqual(await matchTemplate(scene, file), { score: 1, x: 1, y: 1, width: 2, height: 2 });
});
test('openSession rejects unrecognised desktop kinds', async () =>
  assert.rejects(() => openSession({ kind: 'robot', path: 'x' }), /app.kind/));
test('native sessions reject browser-only conditions before launching an agent', async () =>
  assert.rejects(
    () => openSession({ kind: 'windows', path: 'x' }, { testOptions: { browser: 'firefox' } }),
    /only available for web and Electron/,
  ));
test('web session learns controls without field values and supports mobile keyboard steps', async (t) => {
  const server = createServer((req, res) =>
    res.end(
      `<!doctype html><label>Secret<input type=password value=private></label><button onclick="this.innerText='Saved'">Save</button><p>Ready</p>`,
    ),
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const session = await openSession(
    { kind: 'web', path: `http://127.0.0.1:${server.address().port}/` },
    { mobile: true },
  );
  t.after(() => session.close());
  const snapshot = await session.snapshot();
  assert.deepEqual(snapshot.controls, [
    { name: 'Secret', role: 'input', enabled: true },
    { name: 'Save', role: 'button', enabled: true },
  ]);
  assert(!snapshot.text.includes('private'));
  await session.step('available Save');
  await session.step('click Save');
  await session.step('see Saved');
  await session.checkLayout();
});

test(
  'Electron opens the isolated fixture and verifies the saved state',
  { skip: !process.env.QA_BUDDY_TEST_ELECTRON },
  async (t) => {
    const driver = await openSession({
      kind: 'electron',
      path: process.env.QA_BUDDY_TEST_ELECTRON,
      args: [resolve('tests/desktop/sample.cjs')],
    });
    t.after(() => driver.close());
    await driver.step('click Save');
    await driver.step('see Saved');
    if (process.env.QA_BUDDY_TEST_OCR) await driver.step('ocr Saved');
  },
);

test('a named PNG crop can locate and activate a visual-only control', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'qa-visual-'));
  const template = join(folder, 'icon.png');
  t.after(() => rm(folder, { recursive: true, force: true }));
  const server = createServer((req, res) =>
    res.end(
      '<button style="position:absolute;top:20px;left:30px;width:30px;height:30px;background:red;border:0" onclick="this.innerText=\'OK\'"></button>',
    ),
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const driver = await openSession({
    kind: 'web',
    path: 'http://127.0.0.1:' + server.address().port + '/',
    templates: { icon: template },
  });
  t.after(() => driver.close());
  const screen = PNG.sync.read(await driver.screenshot());
  const icon = new PNG({ width: 30, height: 30 });
  PNG.bitblt(screen, icon, 30, 20, 30, 30, 0, 0);
  await writeFile(template, PNG.sync.write(icon));
  await driver.step('image icon');
  await driver.step('click-image icon');
  await driver.step('see OK');
});

test('web test options capture safe quality evidence and read-only API status', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/health') return res.writeHead(204).end();
    if (req.url === '/issues') return res.end('<html lang="en"><button></button><iframe></iframe></html>');
    if (req.url === '/order') return res.end(JSON.stringify({ paid: true, items: ["coffee"] }));
    res.end(
      '<!doctype html><html lang="en"><title>Coffee</title><img alt="Coffee"><label>Search<input></label><p>Ready</p></html>',
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const driver = await openSession(
    { kind: 'web', path: `http://127.0.0.1:${server.address().port}/` },
    {
      testOptions: {
        browser: 'chromium',
        checks: { accessibility: true, visual: true, performance: true, api: true },
      },
    },
  );
  t.after(() => driver.close());
  await driver.step('api GET /health');
  await driver.step('status 204');
  await driver.step('api GET /order');
  await driver.step('json /paid = true');
  await assert.rejects(driver.step('json /paid = "true"'), /did not match/);
  await assert.rejects(driver.step('json /items/length = 1'), /did not match/);
  await driver.step('json /items/0 = "coffee"');
  await driver.step('json /items = ["coffee"]');
  const evidence = await driver.quality();
  assert.deepEqual(evidence.accessibility, []);
  assert.match(evidence.visual.sha256, /^[a-f0-9]{64}$/);
  assert.ok(evidence.performance.loadMs >= 0);
  const issues = await openSession(
    { kind: 'web', path: `http://127.0.0.1:${server.address().port}/issues` },
    { testOptions: { checks: { accessibility: true } } },
  );
  t.after(() => issues.close());
  assert.deepEqual((await issues.quality()).accessibility, [
    'Document has no title.', 'Embedded frame has no title.', 'Button has no accessible name.',
  ]);
});

test('offline condition starts after the first document has loaded', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/health') return res.writeHead(204).end();
    res.end('<!doctype html><html lang="en"><p>Loaded</p></html>');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const driver = await openSession(
    { kind: 'web', path: `http://127.0.0.1:${server.address().port}/` },
    { testOptions: { network: 'offline', checks: { api: true } } },
  );
  t.after(() => driver.close());
  await driver.step('see Loaded');
  await assert.rejects(() => driver.step('api GET /health'));
});

test('API steps require explicit opt-in', async (t) => {
  const server = createServer((request, response) => response.end('<html lang="en">Ready</html>')).listen(
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  t.after(() => server.close());
  const driver = await openSession({ kind: 'web', path: `http://127.0.0.1:${server.address().port}/` });
  t.after(() => driver.close());
  await assert.rejects(() => driver.step('api GET /health'), /Enable read-only API assertions/);
});

test('duplicate visible actions fail before activation, hidden duplicates are ignored', async (t) => {
  const server = createServer((req, res) =>
    res.end(`<!doctype html><button onclick="this.innerText='Wrong'">Read guide</button>
      <a href="#other">Read guide</a><button hidden>Unique</button>
      <button onclick="this.innerText='Done'">Unique</button>`),
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  for (const mobile of [false, true]) {
    const session = await openSession({ kind: 'web', path: `http://127.0.0.1:${server.address().port}/` }, { mobile });
    try {
      for (const step of ['click', 'available'])
        await assert.rejects(session.step(step + ' Read guide'), /ambiguous.*2 visible/i);
      assert.doesNotMatch((await session.snapshot()).text, /Wrong/);
      await session.step('click Unique');
      await session.step('see Done');
    } finally {
      await session.close();
    }
  }
});

test('recording and replay stop before a duplicate is activated, even if the saved ID still exists', async (t) => {
  let duplicate = false;
  const server = createServer((req, res) =>
    res.end(`<!doctype html>
      <button ${duplicate ? '' : 'hidden'} onclick="this.innerText='Wrong'">Read guide</button>
      <button id="intended" onclick="this.innerText='Right'">Read guide</button>`),
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const app = { kind: 'web', path: `http://127.0.0.1:${server.address().port}/` };
  for (const mobile of [false, true]) {
    duplicate = false;
    const session = await openSession(app, { mobile });
    try {
      const first = {};
      await session.step('click Read guide', first);
      assert.ok(first.observed);
      await session.step('see Right');
      duplicate = true;
      await session.step('reload');
      await assert.rejects(session.step('click Read guide', {}), /ambiguous/i);
      await assert.rejects(session.step('click Read guide', { expected: first.observed }), /ambiguous/i);
      assert.doesNotMatch((await session.snapshot()).text, /Wrong|Right/);
    } finally {
      await session.close();
    }
  }
});
