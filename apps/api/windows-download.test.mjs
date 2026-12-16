import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { archiveName, windowsDownload } from './runner-download.mjs';

test('only serve the fixed Windows archive when the checksum matches', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-download-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, archiveName);
  assert.equal(await windowsDownload(null, false, dir), null);
  const data = Buffer.from('PK simulated archive');
  const sha256 = createHash('sha256').update(data).digest('hex');
  await writeFile(path, data);
  assert.equal(await windowsDownload(null, false, dir), null);
  await writeFile(path + '.sha256', sha256 + '\n');
  assert.deepEqual(await windowsDownload(null, false, dir), {
    name: archiveName,
    bytes: data.length,
    sha256,
  });
  const chunks = [];
  const response = new Writable({
    write(chunk, _, done) {
      chunks.push(chunk);
      done();
    },
  });
  response.writeHead = (status, headers) => {
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'application/zip');
    assert.equal(headers['content-disposition'], 'attachment; filename="' + archiveName + '"');
    assert.equal(headers['content-length'], data.length);
  };
  await windowsDownload(response, true, dir);
  assert.deepEqual(Buffer.concat(chunks), data);
  await writeFile(path, 'altered');
  assert.equal(await windowsDownload(null, true, dir), null);
});
