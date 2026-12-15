import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const dashboard = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
const target = 'http://127.0.0.1:4577/';
let label = 'Email',
  action = 'Save',
  output = 'Saved',
  extra = '',
  id = 'save';
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(`<label>${label}<input type="email" id="mail"></label>
    <button data-testid="${id}" onclick="document.querySelector('p').textContent='${output}' + document.querySelector('input').value">${action}</button>
    ${extra}<p></p>`);
}).listen(4577, '127.0.0.1');
await once(server, 'listening');

async function api(path, body) {
  const response = await fetch(
    dashboard + '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await response.json();
  assert.ok(response.ok, data.error);
  return data;
}

try {
  const plan = {
    target,
    name: 'Local healing check',
    mode: 'standard',
    agent: 'Local',
    source: 'docs',
    script: 'fill Email = demo@example.test | click Save | see Saveddemo@example.test',
  };
  const library = await api('library', plan);
  async function run(autoHeal = true) {
    const campaign = await api('campaigns', { ...plan, library, autoHeal, output: 'JSON', limit: 1 });
    assert.equal(campaign.autoHeal, autoHeal);
    for (let attempt = 0; attempt < 150; attempt++) {
      await wait(150);
      const item = (await api('studio')).campaigns.find((entry) => entry.id === campaign.id);
      if (!['testing', 'reporting'].includes(item.status)) {
        assert.ok(item.results.length, item.error);
        return item.results[0];
      }
    }
    throw Error('Campaign did not finish');
  }
  assert.equal((await run()).passed, 1);
  label = 'Email address';
  action = 'Save changes';
  const replay = await run();
  assert.equal(replay.passed, 1);
  assert.equal(replay.healed.length, 2);
  const report = await api('runs/' + replay.runId);
  assert.deepEqual(
    report.tests[0].steps.map((step) => Boolean(step.healed)),
    [true, true, false],
  );
  label = 'Email';
  assert.equal((await run(false)).failed, 1);
  extra = '<button>Save changes</button>';
  assert.equal((await run()).failed, 1);
  extra = '';
  action = 'Delete';
  assert.equal((await run()).failed, 1);
  action = 'Save';
  id = 'another';
  assert.equal((await run()).failed, 1);
  id = 'save';
  action = 'Save changes';
  output = 'Wrong';
  const regression = await run();
  assert.equal(regression.failed, 1);
  assert.equal(regression.failures[0].steps[2].status, 'failed');
  console.log(
    'Stable identity recovery, strict mode, ambiguity, changed intent and assertion checks passed.',
  );
} finally {
  server.close();
}
