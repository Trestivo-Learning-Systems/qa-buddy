import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { PNG } from 'pngjs';

export async function readPng(value) {
  return PNG.sync.read(Buffer.isBuffer(value) ? value : await readFile(value));
}

/**
 * Match a small PNG template inside a screenshot. The returned coordinates are
 * screenshot pixels, suitable for a native-agent point command.
 */
export async function matchTemplate(screenshot, template, { threshold = 0.985 } = {}) {
  const image = await readPng(screenshot);
  const needle = await readPng(template);
  if (needle.width > image.width || needle.height > image.height) return null;
  let best = { score: -1, x: 0, y: 0 };
  // Sampling keeps this bounded for high-density screenshots while alpha means
  // designers can make the template background transparent.
  const stride = Math.max(1, Math.ceil(Math.sqrt((needle.width * needle.height) / 2500)));
  // Compare deterministic samples and abandon candidates outside the error budget.
  const samples = [];
  for (let ty = 0; ty < needle.height; ty += stride) {
    for (let tx = 0; tx < needle.width; tx += stride) {
      const ni = (ty * needle.width + tx) * 4;
      if (needle.data[ni + 3]) samples.push([ni, (ty * image.width + tx) * 4]);
    }
  }
  if (!samples.length) return null;
  const channels = samples.length * 3;
  const maxError = (1 - threshold) * channels * 255;
  for (let y = 0; y <= image.height - needle.height; y++) {
    position: for (let x = 0; x <= image.width - needle.width; x++) {
      let difference = 0;
      const base = (y * image.width + x) * 4;
      for (let i = 0; i < samples.length; i++) {
        const ni = samples[i][0],
          ii = base + samples[i][1];
        for (let c = 0; c < 3; c++) difference += Math.abs(needle.data[ni + c] - image.data[ii + c]);
        if (difference > maxError) continue position;
      }
      const score = 1 - difference / (channels * 255);
      if (score === 1) return { score, x, y, width: needle.width, height: needle.height };
      if (score > best.score) best = { score, x, y };
    }
  }
  return best.score >= threshold ? { ...best, width: needle.width, height: needle.height } : null;
}

export async function ocrText(screenshot) {
  const dir = await mkdtemp(join(tmpdir(), 'qa-buddy-ocr-'));
  const input = join(dir, 'screen.png');
  try {
    await writeFile(input, Buffer.isBuffer(screenshot) ? screenshot : await readFile(screenshot));
    const output = await new Promise((resolve, reject) => {
      const child = spawn('tesseract', [input, 'stdout', '--psm', '6'], {
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let text = '';
      let error = '';
      child.stdout.on('data', (chunk) => (text += chunk));
      child.stderr.on('data', (chunk) => (error += chunk));
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0
          ? resolve(text.replace(/\s+/g, ' ').trim())
          : reject(new Error(`Tesseract failed: ${error.trim() || code}`)),
      );
    });
    return output;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
