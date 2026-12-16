import { createHash } from 'node:crypto';
import { lstat, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const archiveName = 'qa-buddy-windows-x64.zip';
export const macosArchive = 'qa-buddy-macos-arm64.zip';
export const windowsDownload = (response, download, root) =>
  runnerDownload('windows', response, download, root);

// Verify the same file descriptor we serve. Only the fixed runner archive can be downloaded.
export async function runnerDownload(platform, response, download, root = 'artifacts/downloads') {
  if (!['windows', 'macos'].includes(platform)) return null;
  const name = platform === 'windows' ? archiveName : macosArchive;
  const path = join(root, name);
  let file;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size === 0 || info.size > 300 * 1024 * 1024) return null;
    const expected = (await readFile(path + '.sha256', 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/.test(expected)) return null;
    file = await open(path, 'r');
    const stat = await file.stat();
    if (stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size) return null;
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest('hex') !== expected) return null;
    const metadata = { name, bytes: stat.size, sha256: expected };
    if (!download) return metadata;
    response.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="' + name + '"',
      'content-length': stat.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    await pipeline(file.createReadStream({ start: 0, autoClose: false }), response);
    return metadata;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    await file?.close();
  }
}
