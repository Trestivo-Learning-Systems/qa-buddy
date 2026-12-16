import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  createLaunchRecord,
  dependenciesNeedInstall,
  launcherDiagnostics,
  loadLocalEnv,
  localReadiness,
  maxLauncherRestarts,
  nodeIsSupported,
  openBrowser,
  readLaunchRecord,
  removeLaunchRecord,
  restartDelay,
  run,
  sleep,
  stopFileFor,
  waitForDashboard,
  writeLaunchRecord,
} from './local-launcher.mjs';

function owns(record) {
  try {
    const command =
      process.platform === 'win32'
        ? execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-Command',
              `(Get-CimInstance Win32_Process -Filter \"ProcessId=${record.pid}\").CommandLine`,
            ],
            { encoding: 'utf8' },
          )
        : execFileSync('ps', ['-p', String(record.pid), '-o', 'command='], { encoding: 'utf8' });
    const args = command.split(/\s+/);
    return (
      (command.includes('scripts/dev.mjs') && args.includes('--qa-buddy-launch-id=' + record.marker)) ||
      (record.supervisor === true && command.includes('scripts/launch-local.mjs'))
    );
  } catch {
    return false;
  }
}

async function waitForExit(pid, milliseconds = 3500) {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(100);
  }
  return false;
}

async function stopOwned(record) {
  if (process.platform === 'win32') {
    try {
      await run('taskkill.exe', ['/pid', String(record.pid), '/t']);
    } catch (error) {
      // A process may exit between ownership verification and taskkill.
      if (await waitForExit(record.pid, 300)) return;
      throw error;
    }
    if (!(await waitForExit(record.pid)) && owns(record))
      await run('taskkill.exe', ['/pid', String(record.pid), '/t', '/f']);
    return;
  }
  process.kill(record.pid, 'SIGTERM');
  if (!(await waitForExit(record.pid)) && owns(record)) process.kill(record.pid, 'SIGKILL');
}

async function stopFromRecord() {
  const record = readLaunchRecord();
  if (!record) return console.log('QA Buddy is not running from this launcher.');
  // A supervisor record is intentionally never used to signal a PID: unlike the
  // marked dev child, a stale PID could refer to another checkout's launcher.
  // Its private stop marker is sufficient for the supervising process to exit.
  if (!owns(record)) {
    removeLaunchRecord();
    return console.log('Removed a stale launcher record. No process was stopped.');
  }
  const stopFile = stopFileFor(record.marker);
  if (!existsSync(stopFile)) writeFileSync(stopFile, 'stop\n', { mode: 0o600, flag: 'wx' });
  if (record.supervisor) return console.log('Requested this QA Buddy launcher stop.');
  await stopOwned(record);
  if (owns(record)) throw Error('QA Buddy did not stop; its launcher record was kept for a safe retry.');
  removeLaunchRecord(undefined, record.marker);
  console.log('Stopped this QA Buddy launcher.');
}

async function prepare(stopped = () => false) {
  let state = localReadiness();
  if (dependenciesNeedInstall({ ready: state })) {
    if (!process.argv.includes('--guided'))
      throw Error('Dependencies changed or are missing. Run Start QA Buddy to repair this local install.');
    // Updates are safe to repair unattended; only a brand-new setup prompts.
    await run(process.execPath, ['scripts/install-local.mjs', ...(state.settings ? ['--yes'] : [])]);
    loadLocalEnv();
    state = localReadiness();
  }
  if (stopped()) return false;
  if (
    !state.settings ||
    !process.env.PACK_AUTH_STATE_KEY ||
    !(process.env.DATABASE_URL || process.env.PACK_DB_PASSWORD)
  ) {
    await run(process.execPath, ['scripts/init-local.mjs']);
    loadLocalEnv();
  }
  if (stopped()) return false;
  // Idempotently restores a stopped local database; external databases stay untouched.
  if (!process.env.DATABASE_URL) await run('docker', ['compose', 'up', '-d', '--wait', 'postgres']);
  return true;
}

function startChild(marker) {
  return spawn(process.execPath, ['scripts/dev.mjs', '--qa-buddy-launch-id=' + marker], {
    stdio: 'inherit',
    env: { ...process.env, QA_BUDDY_LAUNCH_ID: marker },
  });
}

async function launch() {
  loadLocalEnv();
  if (!nodeIsSupported()) throw Error('QA Buddy requires Node.js 22.13 or newer.');
  const existing = readLaunchRecord();
  if (existing && owns(existing))
    throw Error('QA Buddy is already running from this folder. Use Stop QA Buddy before starting it again.');
  if (existing) removeLaunchRecord();
  const marker = 'qa-buddy-' + randomUUID();
  const stopFile = stopFileFor(marker);
  if (
    !createLaunchRecord({
      pid: process.pid,
      marker,
      stopFile,
      supervisor: true,
      startedAt: new Date().toISOString(),
      restarts: 0,
    })
  )
    throw Error('Another QA Buddy launcher started at the same time. Wait a moment, then try again.');
  let child;
  let stopping = false;
  const shouldStop = () => stopping || existsSync(stopFile);
  const stop = () => {
    stopping = true;
    if (child && child.exitCode === null && !child.killed) child.kill('SIGTERM');
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (!(await prepare(shouldStop))) return;
    for (let restart = 0; restart <= maxLauncherRestarts && !stopping; restart++) {
      if (shouldStop()) break;
      child = startChild(marker);
      const record = {
        pid: child.pid,
        marker,
        stopFile,
        supervisor: false,
        startedAt: new Date().toISOString(),
        restarts: restart,
      };
      writeLaunchRecord(record);
      let exited = false;
      let exitCode = null;
      const exitedPromise = new Promise((resolve) =>
        child.once('exit', (code) => {
          exited = true;
          exitCode = code;
          writeLaunchRecord({
            pid: process.pid,
            marker,
            stopFile,
            supervisor: true,
            startedAt: record.startedAt,
            restarts: restart,
          });
          resolve();
        }),
      );
      try {
        const url = await waitForDashboard(undefined, 40, () => exited || shouldStop());
        if (process.env.QA_BUDDY_MODE === 'central') {
          console.log('QA Buddy is ready at ' + process.env.PACK_CENTRAL_ORIGIN);
          openBrowser(new URL(process.env.PACK_CENTRAL_ORIGIN).origin);
          await exitedPromise;
        } else {
          console.log('QA Buddy is ready at ' + url);
          const account = await fetch(url + '/api/account', {
            redirect: 'error',
            signal: AbortSignal.timeout(3000),
          }).then((r) => r.json());
          if (account.firstRun) {
            const { initial } = await import('../apps/api/local-account.mjs');
            console.log(
              `First sign-in · replace both in the browser\nUsername  ${initial.username}\nPassword  ${initial.password}`,
            );
          } else if (account.mode === 'local' && existsSync('UPDATE-READY.txt')) {
            console.log('Use your existing sign-in or choose “Change username and password” in the browser.');
          }
          openBrowser(url);
          await exitedPromise;
        }
      } catch (error) {
        if (!exited && !stopping) stop();
        await exitedPromise;
        if (shouldStop()) break;
        console.warn('QA Buddy service exited before it was ready:', error.message);
      }
      if (shouldStop() || exitCode === 0) break;
      if (restart === maxLauncherRestarts) {
        console.error('QA Buddy stopped after bounded recovery.', launcherDiagnostics({ record }));
        throw Error('QA Buddy could not stay running. Fix the reported service error, then start it again.');
      }
      console.warn(`Restarting QA Buddy services (${restart + 1}/${maxLauncherRestarts})…`);
      await sleep(restartDelay(restart));
    }
  } finally {
    removeLaunchRecord(undefined, marker);
    try {
      unlinkSync(stopFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (process.argv.includes('--stop')) await stopFromRecord();
else if (process.argv.includes('--diagnose')) {
  loadLocalEnv();
  console.log(JSON.stringify(launcherDiagnostics(), null, 2));
} else await launch();
