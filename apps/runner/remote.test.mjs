import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

test('remote isolation, guided replay, supervised decisions and evidence', { timeout: 45000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'buddy-runner-'));
  const original = process.cwd();
  const local = join(folder, 'local.json');
  const remote = join(folder, 'remote.json');
  const credential = randomUUID();
  const identity = { id: 'remote-reader', method: 'bearer' };
  const app = createServer((req, res) =>
    res
      .setHeader('Content-Type', 'text/html')
      .end(
        (req.headers.authorization === 'Bearer ' + credential ? '<h2>Reader account</h2>' : '') +
          '<h1>Ready</h1><button onclick="this.innerText=\'Saved\'">Save</button>',
      ),
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    app.close();
    process.chdir(original);
    await rm(folder, { recursive: true, force: true });
  });
  const path = 'http://127.0.0.1:' + app.address().port + '/';
  const target = 'app:lab';
  await writeFile(
    local,
    JSON.stringify([
      {
        id: 'lab',
        kind: 'web',
        path,
        profiles: [{ ...identity, verifyText: 'Reader account', tokenEnv: 'PACK_AUTH_REMOTE_FIXTURE' }],
      },
    ]),
  );
  const token = randomUUID();
  const runner = spawn(process.execPath, ['apps/runner/server.mjs'], {
    env: {
      ...process.env,
      PACK_AUTH_REMOTE_FIXTURE: credential,
      PACK_RUNNER_TOKEN: token,
      PACK_APPS_FILE: local,
      PACK_RUNNER_PORT: '0',
      PACK_VIDEO_DIR: join(folder, 'video'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => runner.kill());
  const [chunk] = await once(runner.stdout, 'data');
  const port = String(chunk).match(/port (\d+)/)[1];
  const endpoint = 'http://127.0.0.1:' + port;
  const post = (payload, auth = 'bad') =>
    fetch(endpoint + '/session', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + auth },
      body: JSON.stringify(payload),
    });
  assert.equal((await post({})).status, 401);
  assert.equal(
    (await post({ op: 'open', id: 'unknown', kind: 'web', execution: 'visible' }, token)).status,
    400,
  );
  await writeFile(
    remote,
    JSON.stringify([
      { id: 'lab', kind: 'web', runner: 'VM', profiles: [identity], endpoint, tokenEnv: 'PACK_RUNNER_LAB' },
    ]),
  );
  process.env.PACK_APPS_FILE = remote;
  process.env.PACK_RUNNER_LAB = token;
  const { apps, record, supervise, pending } = await import('../api/sessions.mjs');
  const { execute, learn } = await import('../api/planner.mjs');
  process.chdir(folder);
  assert(!JSON.stringify(apps).includes(token));
  const config = { target, agent: 'Local', source: 'explore', mode: 'standard', id: 'trial' };
  assert.match((await learn(config)).script, /available Save/);
  const protectedRun = await execute({ ...config, profiles: [identity.id], script: 'see Reader account' });
  assert.equal(protectedRun[0].attempts[0].status, 'passed');
  assert(!JSON.stringify(apps).includes(credential));
  const privateRecording = await record('start', { target, profiles: [identity.id] });
  assert.equal(privateRecording.image, null);
  await record('stop', { id: privateRecording.id });
  if (process.env.QA_BUDDY_TEST_VIDEO === '1') {
    await assert.rejects(
      record('start', { target, profiles: [identity.id], video: { mode: 'all' } }),
      /guest session/,
    );
    const [pass] = await execute({ ...config, video: { mode: 'failures' }, script: 'see Ready' });
    assert.equal(pass.video.state, 'deleted');
    assert.deepEqual(await readdir(join(folder, 'video')), []);
    const [failed] = await execute({
      ...config,
      video: { mode: 'matching', match: 'Ready' },
      script: 'see Missing',
    });
    assert.equal(failed.attempts[0].status, 'failed');
    assert.equal(failed.video.state, 'saved');
    assert(failed.video.path.startsWith(join(folder, 'video')));
    assert((await stat(failed.video.path)).size > 0);
    assert(!JSON.stringify(failed.video).includes('base64'));
  }
  const first = await record('start', { target });
  assert(first.image.startsWith('iVBOR'));
  await assert.rejects(record('step', { id: 'other', step: 'click Save' }));
  await record('step', { id: first.id, step: 'click Save' });
  const second = await record('step', { id: first.id, step: 'see Saved' });
  assert.match(second.text, /Saved/);
  const { script } = await record('stop', { id: first.id });
  assert.equal(script, 'click Save | see Saved');
  const supervised = execute({ ...config, script, execution: 'supervised' });
  async function decide(step, approve) {
    for (let i = 0; i < 200 && !pending(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(pending()?.step, step);
    const { token } = pending();
    supervise({ token, approve });
    assert.throws(() => supervise({ token, approve }), /no longer waiting/);
  }
  await decide('click Save', true);
  await decide('see Saved', true);
  assert.equal((await supervised)[0].attempts[0].status, 'passed');
  const stopped = execute({ ...config, script, execution: 'supervised' });
  await decide('click Save', false);
  await assert.rejects(stopped, /stopped/);
  const [failure] = await execute({ ...config, script: 'see Missing' });
  assert.match(failure.artifacts[0].path, /^\/api\/evidence\/.+\.png$/);
});
