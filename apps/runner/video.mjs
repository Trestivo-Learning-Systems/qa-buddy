import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, rmdir, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { once } from 'node:events';

// Only the runner chooses the executable and directory. No video bytes cross the session API.
export async function recordVideo(driver, kind, env = process.env, discovering = false) {
  const root = resolve(env.PACK_VIDEO_DIR || join(homedir(), 'QA Buddy', 'Videos'));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, new Date().toISOString().replaceAll(':', '-') + '-'));
  const file = join(dir, 'session.webm');
  const discard = async () => {
    await rm(file, { force: true });
    await rmdir(dir);
  };
  const fps = 4;
  const child = spawn(
    env.PACK_VIDEO_FFMPEG || 'ffmpeg',
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-vcodec',
      'png',
      '-i',
      'pipe:0',
      '-an',
      '-vf',
      'scale=1366:768:force_original_aspect_ratio=decrease,pad=1366:768:(ow-iw)/2:(oh-ih)/2',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-cpu-used',
      '6',
      '-threads',
      '2',
      '-b:v',
      '1500k',
      '-n',
      file,
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: Object.fromEntries(
        ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME'].filter((k) => env[k]).map((k) => [k, env[k]]),
      ),
    },
  );
  let failed = false,
    frames = 0,
    missed = 0,
    active,
    started,
    done = false,
    timer,
    limited = false;
  const exit = new Promise((resolve) =>
    child.once('close', (code) => {
      if (code !== 0) failed = true;
      resolve();
    }),
  );
  child.stdin.on('error', () => {
    failed = true;
  });
  try {
    await once(child, 'spawn');
  } catch {
    await discard();
    throw Error('Cannot start video encoder. Install FFmpeg or set PACK_VIDEO_FFMPEG on the runner.');
  }
  let previous;
  const write = async (png) => {
    const now = performance.now();
    started ??= now;
    // Hold the last image through a slow action, not the new result.
    const target = Math.min(
      60 * 60 * fps,
      frames + fps * 10,
      Math.max(frames + 1, Math.round(((now - started) * fps) / 1000) + 1),
    );
    while (frames < target && !failed) {
      if (!child.stdin.write(previous && frames < target - 1 ? previous : png))
        await once(child.stdin, 'drain', { signal: AbortSignal.timeout(5000) });
      frames++;
    }
    previous = png;
    if (frames >= 60 * 60 * fps) limited = true;
  };
  const native = kind === 'windows' || kind === 'macos';
  let paused = discovering;
  async function sample() {
    if (active || failed || done || limited) return active;
    active = (async () => {
      let png;
      try {
        png = await driver.screenshot();
      } catch {
        missed++;
        if (native) paused = true;
        return;
      }
      try {
        await write(png);
      } catch {
        failed = true;
      }
    })();
    try {
      await active;
    } finally {
      active = null;
    }
  }

  // Native agents must never receive a screenshot request while discovering or changing window focus.
  const result = { ...driver };
  if (!paused) await sample();
  timer = setInterval(() => {
    if (!paused) void sample();
  }, 1000 / fps);
  timer.unref();
  if (native) {
    for (const method of [
      'discover',
      'windows',
      'selectWindow',
      'snapshot',
      'step',
      'lookup',
      'screenshot',
    ]) {
      if (!driver[method]) continue;
      result[method] = async (...args) => {
        paused = true;
        await active;
        try {
          const value = await driver[method](...args);
          paused = method === 'windows' || (method === 'discover' && value.pending !== false);
          if (!paused && ['snapshot', 'step', 'selectWindow'].includes(method)) await sample();
          return value;
        } catch (error) {
          if (method === 'step' && !error.focusRequired) await sample();
          throw error;
        }
      };
    }
  } else {
    result.step = async (...args) => {
      const value = await driver.step(...args);
      await sample();
      return value;
    };
  }
  result.close = async (keep = true) => {
    clearInterval(timer);
    await active;
    if (!paused) await sample();
    done = true;
    child.stdin.end();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
    await exit;
    clearTimeout(timeout);
    let video;
    try {
      if (keep === false || failed || !frames || !(await stat(file)).size) {
        await discard();
        video = { state: keep === false ? 'deleted' : 'failed' };
      } else video = { state: 'saved', path: file, frames, missed, limited };
    } catch {
      video = { state: 'cleanup required', path: file };
    }
    return { ...(await driver.close()), video };
  };
  return result;
}
