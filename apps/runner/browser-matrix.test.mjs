import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { openSession } from './engine.mjs';

const enabled = process.env.QA_BUDDY_TEST_BROWSERS === '1';

for (const browser of ['chromium', 'firefox', 'webkit']) {
  test(`browser condition opens ${browser}`, { skip: !enabled }, async (t) => {
    const server = createServer((request, response) =>
      response.end('<!doctype html><html lang="en"><body><h1>Ready</h1></body></html>'),
    ).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const driver = await openSession(
      { kind: 'web', path: `http://127.0.0.1:${server.address().port}/` },
      { testOptions: { browser } },
    );
    t.after(() => driver.close());
    await driver.step('see Ready');
    assert.equal((await driver.snapshot()).text, 'Ready');
  });
}
