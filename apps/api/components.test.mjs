import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { components, macosArchive } from './components.mjs';

test('macOS package is served only after its checksum verifies', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-components-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = Buffer.from('PK portable macOS archive');
  const json = (res, status, value) => {
    res.status = status;
    res.value = value;
  };
  const missing = {};
  assert.equal(await components({ method: 'GET' }, missing, '/api/downloads/macos', null, json, root), true);
  assert.equal(missing.status, 404);
  await writeFile(join(root, macosArchive), data);
  await writeFile(
    join(root, macosArchive + '.sha256'),
    createHash('sha256').update(data).digest('hex') + '\n',
  );
  const info = {};
  await components({ method: 'GET' }, info, '/api/downloads/macos', null, json, root);
  assert.equal(info.status, 200);
  assert.equal(info.value.name, macosArchive);
  const chunks = [];
  const response = new Writable({
    write(chunk, encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  response.writeHead = (status, headers) => {
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'application/zip');
  };
  await components({ method: 'GET' }, response, '/api/downloads/macos.zip', null, json, root);
  assert.deepEqual(Buffer.concat(chunks), data);
  await writeFile(join(root, macosArchive), 'changed');
  const changed = {};
  await components({ method: 'GET' }, changed, '/api/downloads/macos', null, json, root);
  assert.equal(changed.status, 404);
});
