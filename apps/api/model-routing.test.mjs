import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visionModels, routeScreens, eligibleModels } from './model-routing.mjs';
import { interpretScreen } from './screen-advice.mjs';
import { videoPolicy, keepVideo } from './video-policy.mjs';

const models = visionModels({
  PACK_VISION_MODEL: 'primary',
  PACK_VISION_ROUTES: JSON.stringify([
    {
      model: 'reviewer',
      url: 'https://example.test/v1/responses',
      effort: 'low',
      keyEnv: 'PACK_VISION_KEY_TEST',
    },
    {
      model: 'specialist',
      url: 'http://127.0.0.1:5555/v1/chat/completions',
      on: ['unavailable', 'uncertain'],
    },
  ]),
  PACK_VISION_KEY_TEST: 'mock-secret',
});
test('single model and ordinary decisions make one request, offline and project controls filter routes', async () => {
  const calls = [];
  const predict = async (_, __, model) => {
    calls.push(model.model);
    return { selector: 'Dispatch' };
  };
  for (const list of [models, models.slice(0, 1)])
    assert.equal((await routeScreens(list, predict, [])({})).selector, 'Dispatch');
  assert.deepEqual(calls, ['primary', 'primary']);
  assert.deepEqual(
    eligibleModels(models, { mode: 'offline', escalate: true }).map((m) => m.model),
    ['primary', 'specialist'],
  );
  assert.deepEqual(eligibleModels(models, { mode: 'enterprise', escalate: false }), [models[0]]);
  assert.throws(() => routeScreens(eligibleModels([models[1]], { mode: 'offline' }), predict, []));
  for (const bad of ['http://example.test', 'https://password@example.test', 'https://example.test?secret=x'])
    assert.throws(() => visionModels({ PACK_VISION_MODEL: 'test', PACK_VISION_URL: bad }));
  assert.throws(() =>
    visionModels({
      PACK_VISION_ROUTES: '[{"url":"https://example.test","model":"a","keyEnv":"DATABASE_URL"}]',
    }),
  );
});
test('uncertainty, model failure and changed controls route by reason without leaking credentials', async () => {
  const notices = [];
  const decide = routeScreens(
    models,
    async (_, __, m) => {
      if (m.model === 'primary') return { research: 'where?' };
      if (m.model === 'reviewer') throw Error(m.key);
      return { selector: 'Dispatch' };
    },
    notices,
  );
  assert.equal((await decide({})).selector, 'Dispatch');
  assert.equal(notices.length, 3);
  assert.match(notices.join(), /reviewer.*uncertain.*specialist.*unavailable/);
  assert(!notices.join().includes('mock-secret'));
  const changed = [];
  const result = await routeScreens(
    models,
    async (_, __, m) => ({ selector: m.model }),
    changed,
  )({ changed: true });
  assert.equal(result.selector, 'reviewer');
  assert.match(changed.at(-1), /changed/);
});
test('an escalated exception cannot become a click or a different error', async () => {
  for (const next of [{ selector: 'Submit', action: 'click' }, { defect: 'different' }]) {
    const result = await routeScreens(
      models,
      async (_, __, m) => (m.model === 'primary' ? { defect: 'E402', selector: 'Back' } : next),
      [],
    )({});
    assert.equal(result.defect, 'E402');
    assert.equal(result.action, 'stop');
    assert.equal(result.selector, null);
  }
});
test('Responses transport sends approved image and requested effort and parses text after reasoning', async (t) => {
  const send = globalThis.fetch;
  t.after(() => (globalThis.fetch = send));
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: url.href, auth: options.headers.authorization, ...JSON.parse(options.body) };
    return Response.json({
      output: [
        { type: 'reasoning' },
        { content: [{ type: 'output_text', text: '{"answer":"Dispatch","selector":"Dispatch"}' }] },
      ],
    });
  };
  const answer = await interpretScreen(
    {
      image: 'cG5n',
      question: 'schedule',
      controls: [{ role: 'button', name: 'Dispatch', selector: 'Dispatch', enabled: true }],
    },
    async () => '',
    models[1],
  );
  assert.equal(answer.selector, 'Dispatch');
  assert.equal(request.auth, 'Bearer mock-secret');
  assert.equal(request.url, models[1].url.href);
  assert.equal(request.reasoning.effort, 'low');
  assert.equal(request.store, false);
  assert.equal(request.input[0].content[1].image_url, 'data:image/png;base64,cG5n');
});
test('guest video retention uses literal failure text, never retains passing matches', () => {
  assert.equal(videoPolicy(), undefined);
  assert.throws(() => videoPolicy({ mode: 'matching', match: '  ' }));
  assert.throws(() => videoPolicy({ mode: 'all' }, ['reader']));
  assert.equal(keepVideo(videoPolicy({ mode: 'all' }), 'passed'), true);
  const fail = videoPolicy({ mode: 'failures' });
  assert.equal(keepVideo(fail, 'passed'), false);
  assert.equal(keepVideo(fail, 'unfinished'), true);
  const match = videoPolicy({ mode: 'matching', match: 'E.42' });
  assert.equal(keepVideo(match, 'failed', 'E142'), false);
  assert.equal(keepVideo(match, 'failed', 'error e.42'), true);
  assert.equal(keepVideo(match, 'passed', 'E.42'), false);
});
