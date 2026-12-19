import { exitTrace } from '../runner/step-syntax.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boards } from './ado.mjs';
import { evaluateRelease, expectedCoverage, releaseSettings, validateDeployment } from './release.mjs';

const azure = { PACK_ADO_ORG: 'contoso', PACK_ADO_PROJECT: 'QA Lab', PACK_ADO_PAT: 'fixture-only' };

test('beta release gates account for every planned lane and a verified repair receipt', () => {
  const item = {
    mode: 'both',
    profiles: ['reviewer'],
    round: 1,
    release: {
      ...releaseSettings({ environment: 'staging', build: 'build-100', commit: 'abc123' }),
      exceptions: [],
    },
  };
  const scenarios = [{ edge: false }, { edge: true }];
  assert.deepEqual(
    expectedCoverage(item, scenarios).map(({ lane, planned }) => [lane, planned]),
    [
      ['standard', 1],
      ['adversarial', 2],
    ],
  );
  const incomplete = evaluateRelease(
    item,
    [
      { project: 'standard · reviewer', attempts: [{ status: 'passed', durationMs: 5 }] },
      { project: 'adversarial · reviewer', attempts: [{ status: 'passed', durationMs: 5 }] },
    ],
    scenarios,
  );
  assert.equal(incomplete.state, 'incomplete');
  assert.match(incomplete.reason, /coverage gap/);
  const ready = evaluateRelease(
    item,
    [
      { project: 'standard · reviewer', attempts: [{ status: 'passed', durationMs: 5 }] },
      { project: 'adversarial · reviewer', attempts: [{ status: 'passed', durationMs: 5 }] },
      { project: 'adversarial · reviewer', attempts: [{ status: 'passed', durationMs: 5 }] },
    ],
    scenarios,
  );
  assert.equal(ready.state, 'ready');
  assert.throws(
    () =>
      validateDeployment(
        {
          previousBuild: 'wrong',
          build: 'build-101',
          previousCommit: 'abc123',
          commit: 'def456',
          environment: 'staging',
        },
        item.release,
      ),
    { status: 409 },
  );
  const receipt = validateDeployment(
    {
      previousBuild: 'build-100',
      build: 'build-101',
      previousCommit: 'abc123',
      commit: 'def456',
      environment: 'staging',
    },
    item.release,
  );
  assert.equal(receipt.build, 'build-101');
});

test('Boards validates configuration and handles Issue fields and unsuccessful responses', async (t) => {
  assert.equal(boards({ ...azure, PACK_ADO_PAT: '' }), null);
  assert.equal(boards({ ...azure, PACK_ADO_ORG: 'https://dev.azure.com/example' }), null);
  const client = boards({ ...azure, PACK_ADO_TYPE: 'Issue' });
  let response = Response.json({ id: 42 });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://dev.azure.com/contoso/QA%20Lab/_apis/wit/workitems/$Issue?api-version=7.1');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['content-type'], 'application/json-patch+json');
    assert.equal(init.headers.authorization, 'Basic ' + Buffer.from(':fixture-only').toString('base64'));
    assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(init.body), [
      { op: 'add', path: '/fields/System.Title', value: 'Title' },
      { op: 'add', path: '/fields/System.Description', value: '&lt;button&gt; &amp; text<br>next' },
    ]);
    return response;
  });
  const create = () => client.create('Title', '<button> & text\nnext');
  assert.equal((await create()).id, 42);
  response = new Response('login page');
  await assert.rejects(create, /No work item ID/);
  response = new Response('denied', { status: 403 });
  await assert.rejects(create, /HTTP 403/);
});

test(
  'plan, report, hand off, claim a single retest and stop on pass or limit',
  { skip: !process.env.PACK_TEST_DATABASE_URL },
  async (t) => {
    const connectionString = process.env.PACK_TEST_DATABASE_URL;
    const admin = new pg.Client({ connectionString });
    await admin.connect();
    const schema = 'pack_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    t.after(async () => {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    const url = new URL(connectionString);
    url.searchParams.set('options', `-c search_path=${schema}`);
    const requests = [];
    let fixed = false;
    let signedIn = false;
    const accessToken = randomUUID();
    let protectedVisits = 0;
    let approved = false;
    const fixture = createServer(async (req, res) => {
      if (req.url === '/factor') {
        protectedVisits++;
        res.setHeader('content-type', 'text/html');
        if (req.headers.cookie === 'fixture=accepted') return res.end('<h1>Signed in as operator</h1>');
        if (approved) {
          res.setHeader('Set-Cookie', 'fixture=accepted; HttpOnly; Path=/');
          return res.end('<h1>Signed in as operator</h1>');
        }
        return res.end(
          '<h1>Approve sign-in on your phone</h1><script>setTimeout(()=>location.reload(),800)</script>',
        );
      }
      if (req.method === 'GET') {
        res.setHeader('content-type', 'text/html');
        if (req.url === '/private') {
          if (!signedIn || req.headers.authorization !== 'Bearer ' + accessToken) {
            res.statusCode = 401;
            return res.end('Sign in');
          }
          return res.end('<h1>Reader workspace</h1>');
        }
        return res.end(`<h1>${fixed ? 'Ready' : 'Pending'}</h1>`);
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push({ url: req.url, auth: req.headers.authorization, data: JSON.parse(body) });
      res.end(JSON.stringify({ key: 'QA-1', choices: [{ message: { content: 'absent Pending' } }] }));
    }).listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    t.after(() => fixture.close());
    const target = `http://127.0.0.1:${fixture.address().port}/`;
    const dir = await mkdtemp(join(tmpdir(), 'buddy-auth-campaign-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'apps.json');
    const factorId = 'fixture-' + randomUUID();
    await writeFile(
      file,
      JSON.stringify([
        {
          id: factorId,
          kind: 'web',
          path: target + 'factor',
          profiles: [
            {
              id: 'operator',
              method: 'password',
              usernameEnv: 'PACK_AUTH_FIXTURE_ACCESS',
              passwordEnv: 'PACK_AUTH_FIXTURE_ACCESS',
              usernameLabel: 'Account',
              passwordLabel: 'Password',
              submitLabel: 'Sign in',
              verifyText: 'Signed in as operator',
            },
          ],
        },
        {
          id: 'protected',
          kind: 'web',
          path: target + 'private',
          profiles: [
            {
              id: 'reader',
              method: 'bearer',
              tokenEnv: 'PACK_AUTH_FIXTURE_ACCESS',
              verifyText: 'Reader workspace',
            },
          ],
        },
      ]),
    );
    Object.assign(process.env, {
      PACK_AUTH_STATE_KEY: randomUUID().replaceAll('-', '').repeat(2),
      PACK_APPS_FILE: file,
      PACK_AUTH_FIXTURE_ACCESS: accessToken,
      ...azure,
      PACK_ADO_TYPE: 'Bug',
      DATABASE_URL: url.href,
      PACK_TARGETS: target,
      PACK_MODEL_URL: target + 'model',
      PACK_MODEL: 'test',
      PACK_MODEL_KEY: 'fake',
      PACK_JIRA_SITE: target,
      PACK_JIRA_PROJECT: 'QA',
      PACK_JIRA_EMAIL: 'fixture',
      PACK_JIRA_TOKEN: 'fake',
      PACK_FIXTURE_URL: target + 'data',
      PACK_FIXTURE_TOKEN: randomUUID(),
      PACK_REPAIR_URL: target + 'repair',
      PACK_REPAIR_TOKEN: 'out',
      PACK_CALLBACK_TOKEN: 'in',
    });
    const { campaigns } = await import('./campaigns.mjs');
    const { db } = await import('./db.mjs');
    t.after(() => db.end());
    const post = (path, input, auth) => campaigns('POST', '/api/' + path, input, auth);
    const config = {
      name: 'Acceptance',
      target,
      mode: 'standard',
      source: 'docs',
      agent: 'Custom',
      docs: 'The release must be ready.',
      output: 'Jira',
      limit: 2,
      repair: true,
    };
    const { script } = await post('learn', config);
    assert.equal(script, 'absent Pending');
    const wait = async (path, status) => {
      for (let i = 0; i < 200; i++) {
        const state = await campaigns('GET', '/api/' + path);
        if (state.status === 'error') assert.fail(state.error);
        if (
          state.status === status &&
          (status !== 'waiting' || !state.repair || state.receipts?.[state.round])
        )
          return state;
        await delay(100);
      }
      assert.fail('Timeout: ' + status);
    };
    const path = 'campaigns/' + (await post('campaigns', { ...config, script })).id;
    assert.equal((await wait(path, 'waiting')).results[0].delivery, 'Jira QA-1');
    assert.deepEqual(
      requests.map((r) => r.url),
      ['/model', '/rest/api/3/issue', '/repair'],
    );
    assert.equal(requests[2].auth, 'Bearer out');
    const callback = new URL(requests[2].data.callback).pathname.slice(5);
    assert.equal(callback, path + '/ready');
    await assert.rejects(post(callback, { round: 1 }, 'Bearer wrong'), { status: 401 });
    fixed = true;
    const responses = await Promise.allSettled([1, 2].map(() => post(callback, { round: 1 }, 'Bearer in')));
    assert.equal(responses.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(responses.find((r) => r.reason).reason.status, 409);
    assert.deepEqual(
      (await wait(path, 'passed')).results.map((r) => r.failed),
      [1, 0],
    );
    assert.equal(requests.length, 4);
    assert.equal(requests[3].url, '/rest/api/3/issue/QA-1/comment');
    const { getRun, ingest } = await import('./ingest.mjs');
    const { report } = await import('./reports.mjs');
    const rounds = (await wait(path, 'passed')).results;
    await t.test('tracker retries use the delivered run across same-round sign-in pauses', async () => {
      const original = await wait(path, 'passed');
      const receipt = original.deliveries.at(-1);
      assert.equal(receipt.runId, rounds[1].runId);
      for (const legacy of [false, true]) {
        const item = structuredClone(original);
        item.id = randomUUID();
        const delivery = item.deliveries.at(-1);
        delivery.status = 'error';
        for (const result of item.results) result.runId = randomUUID();
        delivery.runId = item.results.at(-1).runId;
        if (legacy) delete delivery.runId;
        const resumed = item.results.at(-1);
        resumed.delivery = 'retry pending';
        const paused = { ...resumed, runId: randomUUID(), failed: 1, delivery: 'paused' };
        item.results.splice(1, 0, paused);
        if (!legacy) item.results.push({ ...paused, runId: randomUUID() });
        await db.query('INSERT INTO campaigns(id,state) VALUES ($1,$2)', [item.id, item]);
        const saved = await post('campaigns/' + item.id + '/reconcile', { confirmedAbsent: true });
        assert.equal(saved.results[1].delivery, 'paused');
        assert.equal(saved.results[2].delivery, 'Jira QA-1');
        assert.equal(saved.deliveries.at(-1).runId, resumed.runId);
        const body = requests.at(-1).data.body.content[0].content[0].text;
        assert.ok(body.includes(resumed.runId));
        assert.ok(!body.includes(paused.runId));
      }
    });
    const verified = await getRun(rounds[1].runId);
    assert.equal(verified.baseline.run.id, rounds[0].runId);
    assert.equal(verified.tests[0].steps.at(-1).status, 'passed');
    assert.equal(verified.attempts[0].test_id, verified.tests[0].id);
    assert.equal((await report()).regressions[0].kind, 'fixed');
    const project = 'Reporting fixture';
    const firstRun = await ingest({
      project,
      tests: [
        {
          title: 'Retry',
          file: 'a',
          attempts: [{ status: 'failed', errorMessage: 'try again' }, { status: 'passed' }],
        },
        { title: 'Retry', file: 'b', status: 'passed' },
      ],
    });
    const skipped = await ingest({ project, tests: [{ title: 'Skipped', status: 'skipped' }] });
    assert.equal((await getRun(skipped.runId)).run.status, 'incomplete');
    const analytics = await report(new URLSearchParams({ project, days: 'all' }));
    assert.equal(analytics.summary.checks, 3);
    assert.equal(analytics.summary.pass_rate, 100);
    assert.equal(analytics.noBaseline, true);
    assert.equal(analytics.flaky.length, 1);
    assert.equal(analytics.flaky[0].runId, firstRun.runId);
    await ingest({
      project,
      startedAt: new Date(Date.now() - 10 * 86400000).toISOString(),
      tests: [{ title: 'Earlier', status: 'failed' }],
    });
    const recent = await report(new URLSearchParams({ project, days: '7' }));
    assert.equal(recent.summary.checks, 3);
    assert.equal(recent.previous.pass_rate, 0);
    assert.equal(recent.previous.scored, 1);
    await t.test('recovery counts distinct failed rounds across sign-in pauses and resumes', async () => {
      const project = 'Round history';
      let tick = Date.UTC(2025, 0, 1);
      const startedAt = () => new Date(tick += 1000).toISOString();
      for (const rounds of [[1, 1], [1, 2], [null, null]]) {
        const results = [];
        for (const round of rounds) {
          const { runId } = await ingest({ project, startedAt: startedAt(), tests: [{ title: 'Paused', status: 'failed' }] });
          results.push({ runId, round, interrupted: true });
        }
        const { runId } = await ingest({ project, startedAt: startedAt(), tests: [{ title: 'Resumed', status: 'passed' }] });
        results.push({ runId, round: rounds.at(-1) });
        await db.query('INSERT INTO campaigns(id,state) VALUES ($1,$2)', [randomUUID(), { results }]);
      }
      const { recovery } = await report(new URLSearchParams({ project, days: 'all' }));
      assert.equal(recovery.affected, 3);
      assert.equal(recovery.recovered, 3);
      // Legacy results without round metadata retain separate run counts.
      assert.equal(recovery.repeated, 2);
    });

    const second =
      'campaigns/' +
      (await post('campaigns', { ...config, script: 'absent Ready', repair: false, output: 'JSON' })).id;
    await wait(second, 'waiting');
    await post(second + '/retest', { round: 1 });
    await wait(second, 'exhausted');
    await assert.rejects(post(second + '/retest', { round: 2 }), { status: 409 });

    await t.test('provider can plan ordinary text but cannot introduce a reviewed exit', async sub => {
      const prose = 'see Read the verified-exit guide';
      let content = prose;
      const provider = sub.mock.method(globalThis, 'fetch', async () =>
        Response.json({ choices: [{ message: { content } }] }));
      assert.equal((await post('learn', { ...config, docs: prose })).script, prose);
      content = 'as reader: verified-exit lab @id:Panel within 3s row 2';
      await assert.rejects(post('learn', config), /Review Windows exit mappings locally/);
      assert.equal(provider.mock.callCount(), 2);
    });

    for (const [failure, cleanupFails, loggingFails] of [
      ['cancel'], ['stop-setup'], ['stop-open'], ['stop-step'], ['prompt'], ['preflight'], ['sign-in'], ['confirmed'], ['replacement'],
      ['prompt', true], ['prompt', false, true], ['completion-log', false, true],
    ]) {
      await t.test('reviewed exit preserves campaign evidence after ' + failure +
        (cleanupFails ? ' and failed cleanup' : '') + (loggingFails ? ' and failed logging' : ''), async sub => {
        const { registerPairedRunner, unregisterPairedRunner, pending, supervise } = await import('./sessions.mjs');
        const id = 'lab-' + randomUUID();
        const pair = () => registerPairedRunner({
          id, kind: 'windows', label: 'Synthetic lab', endpoint: 'http://127.0.0.1:4180/',
          token: randomUUID(), profiles: [{ id: 'reader', method: 'existing' }], backend: 'uia3',
        });
        const { target } = pair();
        sub.after(() => unregisterPairedRunner(target));
        let launches = 0;
        let cancelledRequest;
        if (loggingFails) {
          const query = db.query.bind(db);
          sub.mock.method(db, 'query', (sql, params, ...rest) => {
            if (launches === 2 && String(sql).includes('INSERT INTO knowledge_events') &&
                params[0] === target &&
                (failure === 'completion-log' ? params[1] === 'completed' : ['observed', 'completed'].includes(params[1])))
              return Promise.reject(Error('private diagnostic'));
            return query(sql, params, ...rest);
          });
        }
        const calls = [];
        const fixtureActions = [];
        sub.mock.method(globalThis, 'fetch', async (url, init) => {
          if ((cleanupFails || failure === 'stop-setup') && String(url).endsWith('/data')) {
            const { action, namespace } = JSON.parse(init.body);
            fixtureActions.push(action);
            if (failure === 'stop-setup' && action === 'setup')
              await post('campaigns/' + campaign.id + '/stop', { round: 1 });
            return Response.json({ action, namespace, ok: cleanupFails ? action === 'setup' : true });
          }
          assert.equal(url.pathname, '/session');
          const { op } = JSON.parse(init.body);
          calls.push(op);
          if ((failure === 'stop-open' && op === 'openExit') || (failure === 'stop-step' && op === 'step')) {
            await assert.rejects(post('campaigns/' + campaign.id + '/stop', { round: 2 }), { status: 409 });
            assert.equal(init.signal.aborted, false);
            await post('campaigns/' + campaign.id + '/stop', { round: 1 });
            cancelledRequest = init.signal.aborted;
            init.signal.throwIfAborted();
          }
          if (op === 'close') assert.equal(init.signal.aborted, false);
          if (op === 'openExit') {
            if (++launches === 2 && !['prompt', 'preflight', 'completion-log'].includes(failure))
              return Response.json({ authRequired: true, exitCleanupConfirmed: ['confirmed', 'replacement'].includes(failure) }, { status: 409 });
            return Response.json({ id: randomUUID(), backend: 'uia3' });
          }
          if (launches === 2 && failure !== 'completion-log') return Response.json({
            error: 'private diagnostic', exitAssertionRan: op === 'step' && failure === 'prompt',
          }, { status: 400 });
          return Response.json(op === 'step' ? { exited: true } : { cleanup: 'closed' });
        });
        const scenarios = (failure === 'completion-log' ? [1, 2] : [1, 2, 3]).map(row =>
          'as reader: verified-exit ' + id + ' @id:Canvas within 5s row ' + row);
        const migration = scenarios.map((scenario, index) => ({
          scenario, source: 'Demo/Start/Script.mts · row ' + (index + 1),
          sourceMap: [
            'Demo/Start/Script.mts:1 RunAction',
            ...exitTrace(i => 'Demo/Check/Script.mts:' + (i + 1), 5, 5),
            'Demo/Check/Script.mts:7 ' + scenario,
          ],
        }));
        const requestPlan = {
          ...config, target, execution: 'supervised', profiles: ['reader'], agent: 'Local',
          output: 'JSON', repair: false, limit: 1,
          fixture: cleanupFails || failure === 'stop-setup' ? 'managed' : 'none',
          build: 'sample-1', environment: 'lab', gates: { maxFailures: 1 },
          script: scenarios.join('\n'), migration,
        };
        if (failure === 'confirmed') {
          const { saveTest, listTests } = await import('./library.mjs');
          const first = await saveTest(requestPlan);
          const revised = migration.map(entry => ({
            ...entry, sourceMap: entry.sourceMap.map(line => line.replace('rows: 5', 'rows: 6')),
          }));
          await assert.rejects(saveTest({ ...requestPlan, migration: migration.slice(1) }), /Migration evidence/);
          const second = await saveTest({ ...requestPlan, migration: revised });
          const versions = (await listTests()).filter(item => item.id === first.id);
          assert.deepEqual(versions.map(item => item.revision), [2, 1]);
          assert.deepEqual(versions.map(item => item.migration[0].importedRows), [6, 5]);
          assert.deepEqual(versions.map(item => item.migration[0].approvedRows), [3, 3]);
          for (const evidence of [undefined, versions[0].migration])
            await assert.rejects(post('campaigns', { ...requestPlan, library: first, migration: evidence }),
              /Migration evidence/);
          assert.equal(second.id, first.id);
          assert.equal(launches, 0);
          Object.assign(requestPlan, { library: first, migration: versions[1].migration, script: versions[1].script });
        }
        let campaign;
        campaign = await post('campaigns', requestPlan);
        let state;
        for (let attempt = 0; attempt < 200; attempt++) {
          const request = pending();
          if (request?.campaign === campaign.id)
            supervise({ token: request.token, approve: launches < (failure === 'cancel' ? 1 : 2) });
          state = await campaigns('GET', '/api/campaigns/' + campaign.id);
          if (state.status !== 'testing') break;
          await delay(50);
        }
        if (failure === 'stop-setup') {
          assert.equal(state.status, 'stopped');
          assert.deepEqual(calls, []);
          assert.deepEqual(fixtureActions, ['setup', 'cleanup']);
          assert.deepEqual(state.results, []);
          return;
        }
        if (failure.startsWith('stop-')) {
          assert.equal(cancelledRequest, true);
          assert.equal(state.results[0].passed, 0);
          assert.equal(state.results[0].release.coverage[0].missing, 3);
          assert.equal(state.status, 'stopped');
          assert.deepEqual(calls, failure === 'stop-open' ? ['openExit'] : ['openExit', 'step', 'close']);
          assert.equal(state.results[0].interrupted, true);
          assert.equal(state.results[0].release.underlying, 'incomplete');
          assert.equal(state.exitProgress, undefined);
          return;
        }
        if (failure === 'cancel') {
          assert.equal(state.status, 'stopped');
          assert.deepEqual(calls, ['openExit', 'step', 'close']);
          const [partial] = state.results;
          assert.equal(partial.interrupted, true);
          assert.deepEqual([partial.passed, partial.failed], [1, 0]);
          assert.equal(partial.release.coverage[0].missing, 2);
          assert.equal(partial.release.underlying, 'incomplete');
          const history = await getRun(partial.runId);
          assert.equal(history.run.status, 'incomplete');
          assert.deepEqual(history.tests.map(row => row.status), ['passed']);
          return;
        }
        const resumable = ['confirmed', 'replacement'].includes(failure);
        if (loggingFails)
          assert.match(
            state.error,
            failure === 'completion-log' ? /log campaign completion/ : /log the exit observation.*log campaign completion/,
          );
        assert.equal(state.status, resumable ? 'auth_required' : 'error');
        const [result] = state.results;
        if (failure === 'completion-log') {
          assert.equal(result.interrupted, true);
          assert.deepEqual([result.passed, result.failed], [2, 0]);
          assert.equal(result.release.underlying, 'incomplete');
          const history = await getRun(result.runId);
          assert.equal(history.run.status, 'incomplete');
          assert.deepEqual(history.tests.map(row => row.status), ['passed', 'passed']);
          assert.deepEqual(calls, ['openExit', 'step', 'close', 'openExit', 'step', 'close']);
          return;
        }
        if (!resumable) {
          assert.match(state.error, /protected session may still be open/);
          assert.equal(state.exitProgress, undefined);
          for (const action of ['resume', 'verify', 'retest', 'exception']) {
            await assert.rejects(post('campaigns/' + campaign.id + '/' + action, {
              round: 1, profile: 'reader', reason: 'Synthetic review', approvedBy: 'Reviewer',
            }), { status: 409 });
          }
          assert.equal(launches, 2);
          assert.equal(state.results[0].release.state, 'incomplete');
          assert.match(state.results[0].release.reason, /cleanup unverified/);
        }
        if (cleanupFails) {
          assert.deepEqual(fixtureActions, ['setup', 'cleanup']);
          assert.match(state.error, /Test data cleanup/);
          assert.equal(result.fixtureReceipt.cleaned, false);
          assert.deepEqual(result.fixtureReceipt, state.fixtureReceipt);
        }
        assert.equal(result.release.underlying, 'incomplete');
        assert.match(result.release.reason, resumable ? /Authentication/ : /interrupted/);
        assert.ok(result.runId);
        const [coverage] = result.release.coverage;
        assert.deepEqual([coverage.executed, coverage.completed, coverage.missing],
          failure === 'prompt' ? [2, 2, 1] : [2, 1, 2]);
        assert.deepEqual([result.passed, result.failed], [1, 1]);
        assert.match(result.tests[0].title, /row 1$/);
        assert.match(result.failures[0].error.message, resumable ? /row 2.*sign-in/ : /row 2.*Cleanup unverified/);
        const attempted = ['prompt', 'preflight'].includes(failure);
        assert.equal(result.failures[0].steps[0].status, attempted ? 'failed' : 'notRun');
        if (attempted) {
          const run = await getRun(result.runId);
          const row = run.tests.find(test => test.title.endsWith('row 2'));
          assert.equal(row.steps[0].exitAssertionRan, failure === 'prompt');
        }
        assert.ok(!JSON.stringify(state).includes('private diagnostic'));
        assert.deepEqual(calls, ['openExit', 'step', 'close', 'openExit',
          ...(attempted ? ['step', 'close'] : [])]);
        if (failure === 'replacement') {
          assert.equal(state.exitProgress.completed.length, 1);
          unregisterPairedRunner(target);
          assert.equal(pair().target, target);
          await assert.rejects(post('campaigns/' + campaign.id + '/resume', { round: 1 }),
            { status: 409, message: /registration changed/ });
          const paused = await campaigns('GET', '/api/campaigns/' + campaign.id);
          assert.equal(paused.status, 'auth_required');
          assert.deepEqual(paused.results, state.results);
          assert.equal(launches, 2);
          await post('campaigns/' + campaign.id + '/stop', { round: 1 });
          return;
        }
        if (resumable) {
          await post('campaigns/' + campaign.id + '/exception', {
            round: 1, runId: result.runId, approvedBy: 'Reviewer', reason: 'Reviewed sign-in pause',
          });
          await post('campaigns/' + campaign.id + '/resume', { round: 1 });
          const approvals = [];
          for (let attempt = 0; attempt < 200; attempt++) {
            const request = pending();
            if (request?.campaign === campaign.id) {
              approvals.push(request.step.match(/row (\d+)$/)?.[1]);
              supervise({ token: request.token, approve: approvals.length <= 2 });
            }
            state = await campaigns('GET', '/api/campaigns/' + campaign.id);
            if (state.status !== 'testing') break;
            await delay(50);
          }
          assert.deepEqual(approvals, ['2', '3']);
          assert.equal(launches, 4);
          assert.equal(state.status, 'passed');
          assert.equal(state.release.planId, 'library-' + requestPlan.library.id + '-v1');
          assert.deepEqual(state.migration, migration.map((entry, index) => ({
            ...entry, row: index + 1, originalRows: null, importedRows: 5, approvedRows: 3,
          })));
          assert.equal(state.round, 1);
          assert.equal(state.exitProgress, undefined);
          assert.equal(state.results[0].release.underlying, 'incomplete');
          assert.equal(state.results[0].release.state, 'exception');
          assert.equal(state.results[0].release.exceptions[0].runId, result.runId);
          const final = state.results.at(-1);
          assert.deepEqual(final.release.exceptions, []);
          assert.deepEqual(final.tests.map(test => test.title.slice(-5)), ['row 1', 'row 2', 'row 3']);
          assert.deepEqual([final.passed, final.failed], [3, 0]);
          assert.equal(final.release.underlying, 'ready');
          assert.deepEqual([final.total, final.carried], [3, 1]);
          const history = await db.query(
            'SELECT title, status FROM tests WHERE run_id IN ($1, $2) ORDER BY title, status',
            [result.runId, final.runId],
          );
          assert.deepEqual(history.rows.map(row => [row.title.slice(-5), row.status]), [
            ['row 1', 'passed'], ['row 2', 'failed'], ['row 2', 'passed'], ['row 3', 'passed'],
          ]);
        }
      });
    }

    const fetchLocal = globalThis.fetch;
    const posted = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (String(url).startsWith(target)) return fetchLocal(url, init);
      posted.push({ url, method: init.method, patch: JSON.parse(init.body) });
      return Response.json({ id: 71 });
    });
    const studio = await campaigns('GET', '/api/studio');
    assert.equal(studio.routes.ADO, 'contoso/QA Lab · Bug');
    assert.ok(!JSON.stringify(studio).includes(azure.PACK_ADO_PAT));
    fixed = false;
    const third = 'campaigns/' + (await post('campaigns', { ...config, script, output: 'ADO' })).id;
    const round = (await wait(third, 'waiting')).results[0];
    assert.match(posted[0].url, /workitems\/\$Bug\?api-version=7.1$/);
    assert.equal(posted[0].patch[1].path, '/fields/Microsoft.VSTS.TCM.ReproSteps');
    assert.ok(posted[0].patch[1].value.includes(round.runId));
    assert.equal(round.workItem.url, 'https://dev.azure.com/contoso/QA%20Lab/_workitems/edit/71');
    assert.deepEqual(requests.at(-1).data.workItem, round.workItem);
    fixed = true;
    await post(third + '/ready', { round: 1 }, 'Bearer in');
    await wait(third, 'passed');
    assert.equal(posted.length, 2);
    assert.equal(posted[0].method, 'POST');
    assert.equal(posted[1].method, 'PATCH');
    assert.equal(posted[1].patch[0].path, '/fields/System.History');
    assert.match(posted[1].url, /workitems\/71\?api-version=7.1$/);

    const profile = {
      target: 'app:protected',
      profile: 'reviewer',
      label: 'Review staff',
      verifyText: 'Reader workspace',
    };
    await post('auth/create', profile);
    await assert.rejects(post('auth/create', profile), { status: 409 });
    await assert.rejects(post('auth/create', { ...profile, target }), { status: 400 });
    await post('auth/forget', profile);
    assert.equal((await db.query('SELECT count(*) FROM auth_events WHERE success')).rows[0].count, '1');
    const before = requests.length;
    const protectedConfig = {
      ...config,
      agent: 'Local',
      target: 'app:protected',
      profiles: ['reader'],
      script: 'as reader: see Reader workspace',
    };
    await assert.rejects(post('campaigns', { ...protectedConfig, profiles: ['unknown'] }), { status: 400 });
    const blocked = 'campaigns/' + (await post('campaigns', protectedConfig)).id;
    const paused = await wait(blocked, 'auth_required');
    assert.equal(paused.round, 1);
    assert.deepEqual(paused.results, []);
    assert.equal(requests.length, before);
    await assert.rejects(post(blocked + '/ready', { round: 1 }, 'Bearer in'), { status: 409 });
    signedIn = true;
    await post('auth/verify', { target: 'app:protected', profile: 'reader' });
    await post(blocked + '/resume', { round: 1 });
    const restored = await wait(blocked, 'passed');
    assert.equal(restored.round, 1);
    assert.equal(restored.results.length, 1);
    assert.equal(requests.length, before);
    assert(!JSON.stringify(await campaigns('GET', '/api/studio')).includes(accessToken));
    await assert.rejects(post(blocked + '/resume', { round: 1 }), { status: 409 });

    const site = {
      id: 'orders',
      label: 'QA orders',
      path: 'https://qa.example.test/',
      allowedLoginOrigins: ['https://id.example.test'],
    };
    await assert.rejects(post('auth/site', { ...site, path: 'http://qa.example.test/' }), { status: 400 });
    await assert.rejects(post('auth/site', { ...site, allowedLoginOrigins: ['https://example.test/path'] }), {
      status: 400,
    });
    assert.equal((await post('auth/site', site)).target, 'app:orders');
    await post('auth/create', { ...profile, target: 'app:orders', mfa: true });
    const known = await post('campaigns', {
      ...protectedConfig,
      target: 'app:orders',
      profiles: ['reviewer'],
      script: 'see Signed in',
    });
    assert.deepEqual(known.mfaPending, ['reviewer']);
    assert.equal(known.execution, 'visible');
    assert.equal(known.status, 'auth_required');
    await post('campaigns/' + known.id + '/stop', { round: 1 });

    const factor = {
      ...protectedConfig,
      target: 'app:' + factorId,
      profiles: ['operator'],
      script: 'see Signed in as operator',
    };
    const route = 'campaigns/' + (await post('campaigns', factor)).id;
    const challenge = await wait(route, 'auth_required');
    assert.deepEqual(challenge.mfaPending, ['operator']);
    assert.match(challenge.error, /trusted device/);
    assert.equal(
      (await db.query("SELECT challenge FROM auth_factors WHERE profile='operator'")).rows[0].challenge,
      'push',
    );
    const visits = protectedVisits;
    const replay = await post('campaigns', factor);
    assert.equal(replay.status, 'auth_required');
    await post('campaigns/' + replay.id + '/stop', { round: 1 });
    await assert.rejects(post(route + '/ready', { round: 1 }, 'Bearer in'), { status: 409 });
    await assert.rejects(post(route + '/verify', { round: 1, profile: 'other' }), { status: 409 });
    assert.equal(
      (await post(route + '/resume', { round: 1, mfaVerified: { operator: Date.now() } })).status,
      'auth_required',
    );
    assert.equal(protectedVisits, visits);
    assert.equal(requests.length, before);
    if (process.env.QA_BUDDY_TEST_HEADED === '1') {
      t.after(() => rm('data/auth-state/' + factorId + '~operator.json.enc', { force: true }));
      const verifying = post(route + '/verify', { round: 1, profile: 'operator' });
      try {
        for (let n = 0; n < 80 && protectedVisits === visits; n++) await delay(100);
        const live = (await campaigns('GET', '/api/studio')).authChallenge;
        assert.equal(live.challenge, 'push');
        assert.equal(live.profile, 'operator');
      } finally {
        approved = true;
        await verifying;
      }
      const ready = await wait(route, 'auth_required');
      assert.deepEqual(ready.mfaPending, []);
      await post(route + '/resume', { round: 1 });
      assert.equal((await wait(route, 'passed')).round, 1);
      await post('auth/forget', { target: factor.target, profile: 'operator' });
    }
  },
);
