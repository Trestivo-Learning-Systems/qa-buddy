import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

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
    const fixture = createServer(async (req, res) => {
      if (req.method === 'GET') {
        res.setHeader('content-type', 'text/html');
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
    Object.assign(process.env, {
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
  },
);
