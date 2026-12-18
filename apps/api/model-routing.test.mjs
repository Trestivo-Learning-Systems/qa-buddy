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

test('local secondary vision reports sanitized outcomes and retains primary guidance on failure', async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = fetch;
  });
  const routes = [models[0], { ...models[2], effort: 'high', key: 'private-key' }];
  const input = {
    question: 'Find reports',
    image: 'private-image',
    controls: [{ enabled: true, role: 'button', selector: 'Reports', name: 'Reports' }],
  };
  const chat = (content) => Response.json({ choices: [{ message: { content } }] });
  for (const [expected, respond] of [
    ['success', () => chat('{"answer":"Open reports","selector":"Reports"}')],
    [
      'timeout',
      () => {
        throw new DOMException('private-error', 'TimeoutError');
      },
    ],
    [
      'transport failure',
      () => {
        throw Error('private-error');
      },
    ],
    [
      'HTTP 400 · unsupported effort',
      () => new Response('unsupported reasoning_effort private', { status: 400 }),
    ],
    ['HTTP 503 · HTTP error', () => new Response('private', { status: 503 })],
    ['HTTP 200 · malformed JSON', () => chat('{private')],
    ['HTTP 200 · malformed JSON', () => new Response('private')],
    ['HTTP 200 · invalid response format', () => chat('{}')],
    ['HTTP 200 · incomplete model output', () => Response.json({ choices: [{ finish_reason: 'length' }] })],
  ]) {
    const notices = [];
    let effort;
    globalThis.fetch = async (_, options) => {
      const body = JSON.parse(options.body);
      if (body.model === 'primary') return chat('{"answer":"Check the menu"}');
      effort = body.reasoning_effort;
      return respond();
    };
    const advice = await routeScreens(routes, interpretScreen, notices)(input);
    assert.equal(effort, 'high');
    assert.match(notices[1], /specialist \(high\) · uncertain · \d+ ms/);
    assert.doesNotMatch(notices.join(), /private|Check the menu|Open reports/);
    if (expected === 'success') {
      assert.equal(advice.selector, 'Reports');
      assert.match(notices[1], /HTTP 200/);
    } else {
      assert.ok(notices[1].endsWith(expected), notices[1]);
      assert.equal(advice.answer, 'Check the menu');
      assert.equal(advice.selector, null);
    }
  }
});

test('local streaming timeout keeps only guidance and a subsequent escalation can succeed', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const notices = [];
  const input = {
    image: 'synthetic',
    question: 'Find reports',
    changed: true,
    controls: [{ role: 'button', name: 'Reports', selector: 'Reports', enabled: true }],
  };
  const secondary = { ...models[0], model: 'review', effort: 'high' };
  const decide = routeScreens([models[0], secondary], interpretScreen, notices);
  let reviews = 0;
  globalThis.fetch = async (_, options) => {
    const call = JSON.parse(options.body);
    assert.equal(call.stream, true);
    if (call.model !== 'review')
      return Response.json({
        choices: [{ message: { content: '{"answer":"Primary advice","selector":"Reports"}' } }],
      });
    const attempt = ++reviews;
    const stream = new ReadableStream({
      start(controller) {
        const send = (value) => controller.enqueue(new TextEncoder().encode('data: ' + value + '\n\n'));
        send(JSON.stringify({ choices: [{ delta: { reasoning: 'private reasoning' } }] }));
        send(
          JSON.stringify({ choices: [{ delta: { content: '{"answer":"Review","selector":"Reports"}' } }] }),
        );
        if (attempt === 1) return;
        send(
          JSON.stringify({
            choices: [{ finish_reason: 'stop' }],
            load_duration: 1000000,
            queue_duration: 2000000,
            eval_duration: 5000000,
          }),
        );
        send('[DONE]');
        controller.close();
      },
      pull(controller) {
        if (attempt === 1) controller.error(new DOMException('private timeout', 'TimeoutError'));
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  const failed = await decide(input);
  assert.equal(failed.answer, 'Primary advice');
  assert.equal(failed.selector, null);
  assert.equal(failed.action, 'stop');
  assert.match(notices.at(-1), /firstToken \d+ ms.*timeout/);
  assert.equal((await decide(input)).selector, 'Reports');
  assert.match(notices.at(-1), /load 1 ms.*queue 2 ms.*firstToken \d+ ms.*generation 5 ms.*afterFirstToken/);
  assert.doesNotMatch(notices.join(), /private|synthetic|Reports/);
});

test('deep stream separates first delta, idle and hard deadlines and clears timers', async (t) => {
  const { generationBudget } = await import('./vision-timing.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = (ms) => t.mock.timers.tick(ms);
  const initial = generationBudget(20, 10, 50);
  tick(20);
  assert.equal(initial.signal.reason.message, 'first token');
  initial.close();
  const stalled = generationBudget(20, 10, 50);
  stalled.progress();
  tick(10);
  assert.equal(stalled.signal.reason.message, 'idle');
  stalled.close();
  const active = generationBudget(20, 10, 50);
  for (let i = 0; i < 9; i++) {
    tick(5);
    active.progress();
    assert.equal(active.signal.aborted, false);
  }
  tick(5);
  assert.equal(active.signal.reason.message, 'total');
  active.close();
  const closed = generationBudget(20, 10, 50);
  closed.close();
  tick(100);
  assert.equal(closed.signal.aborted, false);
});

test('only generated content extends a stream, never empty frames or heartbeat comments', async () => {
  const { readVisionStream } = await import('./vision-timing.mjs');
  let count = 0;
  const lines = [{}, { reasoning: 'private' }, { content: '' }, { content: 'body' }].map(
    (delta) => 'data: ' + JSON.stringify({ choices: [{ delta }] }),
  );
  const response = new Response([': pulse', ...lines, 'data: [DONE]', ''].join('\n'));
  const metrics = {};
  const result = await readVisionStream(response, metrics, performance.now(), {
    progress() {
      count++;
    },
  });
  assert.equal(count, 2);
  assert.equal(metrics.deltas, 2);
  assert.ok(metrics.lastDelta >= metrics.firstToken);
  assert.equal(result.choices[0].finish_reason, 'length');
  assert.doesNotMatch(JSON.stringify(metrics), /body|private/);
});

test('deep local streaming sends a bounded token budget and honors high effort', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let body;
  globalThis.fetch = async (_, options) => {
    body = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ answer: 'Review' }) } }] });
  };
  await interpretScreen({ question: 'Show the directory', image: 'test', controls: [] }, undefined, {
    ...models[0],
    effort: 'high',
  });
  assert.equal(body.max_tokens, 6000);
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.stream, true);
  assert.equal(body.max_completion_tokens, undefined);
  assert.equal(body.response_format, undefined);
});

const directory = {
  question: 'Open a blank supplier form and stop before saving.',
  image: 'synthetic',
  route: { surface: 'windows', reviewOnly: false, path: ['F4 Suppliers'], shortcuts: [] },
  controls: [
    {
      name: 'F3 Search Suppliers',
      role: 'button',
      controlType: 'MenuShortcut',
      automationId: 'itemSuppliers',
      selector: '@id:itemSuppliers',
      enabled: true,
    },
    {
      name: 'New...',
      role: 'button',
      controlType: 'BlankFormLauncher',
      automationId: 'btnNew',
      selector: 'New...',
      enabled: true,
    },
  ],
};

async function reviewCase(outcome, choice, input = directory) {
  const original = globalThis.fetch;
  const calls = [],
    notices = [];
  const message = (content) =>
    Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  globalThis.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (calls.length === 1) return message({ answer: 'Unsure' });
    if (calls.length === 2)
      return outcome === 'conflict'
        ? message({ answer: 'Untrusted output', selector: 'New...', evidence: 'Heading' })
        : outcome === 'limit'
          ? Response.json({ choices: [{ finish_reason: 'length' }] })
          : new Response(
              'data: {"choices":[{"delta":{"content":"unfinished"},"finish_reason":"length"}]}\n\n' +
                (outcome === 'stream-limit' ? 'data: [DONE]\n\n' : ''),
              { headers: { 'content-type': 'text/event-stream' } },
            );
    return message(choice);
  };
  try {
    const advisory = await routeScreens(
      [models[0], { ...models[0], model: 'second' }],
      interpretScreen,
      notices,
    )(input);
    return { advisory, calls, notices };
  } finally {
    globalThis.fetch = original;
  }
}

test('local Windows review rechecks a numbered list after conflict or token limit', async () => {
  for (const reason of ['conflict', 'limit', 'stream-limit']) {
    const { advisory, calls, notices } = await reviewCase(reason, { choice: 1 });
    assert.deepEqual(
      calls.map((c) => c.model),
      ['primary', 'second', 'primary'],
    );
    assert.equal(advisory.selector, '@id:itemSuppliers');
    assert.match(notices.at(-1), /proposed navigation/);
    assert.doesNotMatch(JSON.stringify(calls[2]), /Untrusted output|New\.\.\.|@id:|Heading/);
    assert.doesNotMatch(notices.join(), /Suppliers|synthetic/);
  }
});

test('bad recovery choices stop without another retry', async () => {
  for (const value of [
    { choice: 0 },
    { choice: -1 },
    { choice: 2 },
    { choice: '1' },
    { choice: 1, evidence: 'claimed' },
    { selector: 'New...' },
  ]) {
    const { advisory, calls } = await reviewCase('conflict', value);
    assert.equal(calls.length, 3);
    assert.equal(advisory.reviewStopped, true);
    assert.equal(advisory.selector, null);
    assert.ok(!advisory.evidence);
  }
});

test('no retry for disconnected streams, tasks, review-only, ambiguous or changed screens', async () => {
  for (const change of [
    {},
    { task: {} },
    { changed: true },
    { researched: true },
    { route: { ...directory.route, shortcuts: [['F4', 'Directory']] } },
    { route: { ...directory.route, surface: 'web' } },
    { route: { ...directory.route, reviewOnly: true } },
    { controls: [directory.controls[1]] },
    { controls: [...directory.controls, directory.controls[0]] },
    { controls: [directory.controls[0], { ...directory.controls[0], selector: '@id:itemOther', automationId: 'itemOther' }] },
    { controls: [{ ...directory.controls[0], name: 'F3 Rechercher' }] },
    { controls: [{ ...directory.controls[0], enabled: false }] },
  ]) {
    const { advisory, calls } = await reviewCase(
      Object.keys(change).length ? 'limit' : 'disconnect',
      { choice: 1 },
      { ...directory, ...change },
    );
    assert.equal(calls.length, 2);
    assert.equal(advisory.selector, null);
  }
});

test('local menu recovery stays off for hosted reviewers and longer model chains', async () => {
  for (const chain of [
    [models[0], models[1]],
    [models[1], models[0]],
    [models[0], models[2], models[0]],
  ]) {
    const calls = [];
    await routeScreens(chain, async (input) => {
      calls.push(input);
      return calls.length === 1
        ? { answer: 'Uncertain' }
        : { answer: 'Conflict', selector: directory.controls[0].selector, evidence: 'Directory' };
    }, [])(directory);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((input) => !input.searchReview));
  }
});

test('Windows retained keys use text-only prompts across chat and Responses', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const requests = [];
  globalThis.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    requests.push((body.input || body.messages)[0].content);
    const text = JSON.stringify({ answer: 'Review', action: 'click', selector: 'Review' });
    return Response.json(body.input
      ? { output: [{ content: [{ type: 'output_text', text }] }] }
      : { choices: [{ message: { content: text } }] });
  };
  for (const model of models.slice(0, 2))
    await interpretScreen({
      image: null, question: 'Add a city', task: { fields: [], controlsOnly: true, retained: ['City'] },
      controls: [{ enabled: true, selector: 'Review', name: 'Review', role: 'button' }],
    }, undefined, model);
  for (const content of requests) {
    assert.equal(content.length, 1);
    assert.match(content[0].text, /Never ask for or repeat values/);
    assert.match(content[0].text, /"retained":\["City"\]/);
  }
});

test('a proposed repeat of a retained Windows key asks for review without calling a second model', async () => {
  let calls = 0;
  const advice = await routeScreens(models, async () => {
    calls++;
    return { action: 'fill', field: 'City', selector: null, answer: 'Repeat the city' };
  }, [])({ task: { controlsOnly: true, retained: ['City'] } });
  assert.equal(calls, 1);
  assert.equal(advice.selector, null);
  assert.equal(advice.reviewStopped, true);
});
