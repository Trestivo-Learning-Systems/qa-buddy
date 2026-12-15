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

const azure = { PACK_ADO_ORG: 'contoso', PACK_ADO_PROJECT: 'QA Lab', PACK_ADO_PAT: 'fixture-only' };

test('Boards validates configuration and handles Issue fields and unsuccessful responses', async t => {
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
    const fixture = createServer(async (req, res) => {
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
    await writeFile(file, JSON.stringify([{id:'protected', kind:'web', path:target+'private',
      profiles:[{id:'reader', method:'bearer',tokenEnv:'PACK_AUTH_FIXTURE_ACCESS',verifyText:'Reader workspace'}]}]));
    Object.assign(process.env, {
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
    assert.equal(requests.length, 3);
    const second =
      'campaigns/' +
      (await post('campaigns', { ...config, script: 'absent Ready', repair: false, output: 'JSON' })).id;
    await wait(second, 'waiting');
    await post(second + '/retest', { round: 1 });
    await wait(second, 'exhausted');
    await assert.rejects(post(second + '/retest', { round: 2 }), { status: 409 });

    const fetchLocal = globalThis.fetch;
    const posted = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (String(url).startsWith(target)) return fetchLocal(url, init);
      posted.push({ url, patch: JSON.parse(init.body) });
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
    assert.equal(posted.length, 1);

    const profile = {target:'app:protected',profile:'reviewer',label:'Review staff',verifyText:'Reader workspace'};
    await post('auth/create',profile);
    await assert.rejects(post('auth/create',profile),{status:409});
    await assert.rejects(post('auth/create',{...profile,target}),{status:400});
    await post('auth/forget',profile);
    assert.equal((await db.query('SELECT count(*) FROM auth_events WHERE success')).rows[0].count,'1');
    const before = requests.length;
    const protectedConfig = {...config, agent:'Local', target:'app:protected',profiles:['reader'],script:'as reader: see Reader workspace'};
    await assert.rejects(post('campaigns',{...protectedConfig,profiles:['unknown']}),{status:400});
    const blocked = 'campaigns/' + (await post('campaigns',protectedConfig)).id;
    const paused = await wait(blocked,'auth_required');
    assert.equal(paused.round,1);
    assert.deepEqual(paused.results,[]);
    assert.equal(requests.length,before);
    await assert.rejects(post(blocked+'/ready',{round:1},'Bearer in'),{status:409});
    signedIn = true;
    await post('auth/verify',{target:'app:protected',profile:'reader'});
    await post(blocked+'/resume',{round:1});
    const restored = await wait(blocked,'passed');
    assert.equal(restored.round,1);
    assert.equal(restored.results.length,1);
    assert.equal(requests.length,before);
    assert(!JSON.stringify(await campaigns('GET','/api/studio')).includes(accessToken));
    await assert.rejects(post(blocked+'/resume',{round:1}),{status:409});
  },
);
