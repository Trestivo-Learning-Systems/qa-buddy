import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

// Node runs this file in its own process. Configure providers before importing the shared planner.
process.env.OPENAI_API_KEY = randomUUID();
process.env.OPENAI_MODEL = 'fixture-model';
process.env.OLLAMA_MODEL = 'fixture-local';
const { askProvider, learn, targets } = await import('./planner.mjs');
const { advise } = await import('./advisor.mjs');

test.beforeEach(() => {
  delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
  delete process.env.OPENAI_REASONING_EFFORT;
});

test('OpenAI planning and advice share completion limits and optional effort across model names', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body));
    const content = requests.length === 1 ? 'see Welcome' : '{"answer":"ok"}';
    return Response.json({ choices: [{ message: { content } }] });
  });
  const input = {
    target: targets[0],
    agent: 'OpenAI',
    mode: 'standard',
    source: 'docs',
    docs: 'see Welcome',
  };
  assert.equal((await learn(input)).script, 'see Welcome');
  assert.equal(requests[0].max_completion_tokens, 1500);
  assert.equal('reasoning_effort' in requests[0], false);
  process.env.OPENAI_MAX_COMPLETION_TOKENS = '4096';
  process.env.OPENAI_REASONING_EFFORT = 'low';
  assert.equal((await advise({ agent: 'OpenAI', question: 'Next?', context: 'Sample' })).answer, 'ok');
  assert.equal(requests[1].max_completion_tokens, 4096);
  assert.equal(requests[1].reasoning_effort, 'low');
  for (const body of requests) {
    assert.equal(body.model, 'fixture-model');
    assert.equal('max_tokens' in body, false);
  }
});

test('invalid OpenAI settings stop before sending and leave other planners alone', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  });
  for (const value of ['0', '-2', '1.5', '1e3', '9007199254740992']) {
    process.env.OPENAI_MAX_COMPLETION_TOKENS = value;
    await assert.rejects(askProvider('OpenAI', 'Sample'), /OPENAI_MAX_COMPLETION_TOKENS/);
  }
  delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
  process.env.OPENAI_REASONING_EFFORT = 'unsupported';
  await assert.rejects(askProvider('OpenAI', 'Sample'), /OPENAI_REASONING_EFFORT/);
  assert.equal(requests.length, 0);
  assert.equal(await askProvider('Ollama', 'Sample'), 'ok');
  assert.equal(requests[0].max_tokens, 1500);
  assert.equal('max_completion_tokens' in requests[0], false);
  assert.equal('reasoning_effort' in requests[0], false);
});

test('parameter errors offer fixed hints without disclosing provider text', async (t) => {
  let param, status;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { param, message: 'private marker' } }, { status }),
  );
  for (const [field, code, hint] of [
    ['reasoning_effort', 400, /OPENAI_REASONING_EFFORT/],
    ['max_completion_tokens', 422, /OPENAI_MAX_COMPLETION_TOKENS/],
    ['model', 400, /OPENAI_MODEL/],
    ['private marker', 400, /HTTP 400/],
    ['model', 401, /HTTP 401/],
  ]) {
    param = field;
    status = code;
    await assert.rejects(askProvider('OpenAI', 'Sample'), (error) => {
      assert.match(error.message, hint);
      assert.doesNotMatch(error.message, /private marker/);
      return error.status === 502;
    });
  }
});

test('API expectations bind to a preceding request in the same scenario', async () => {
  const { parse } = await import('./planner.mjs');
  assert.throws(() => parse('json /paid = true'), /Run api GET/);
  assert.throws(() => parse('api GET /order | status 200\njson /paid = true'), /Run api GET/);
  assert.throws(() => parse('api GET /order | json /wrong~3 = null'), /Line 1/);
  assert.equal(parse('api GET /order | json /a~1b = false')[0].steps.length, 2);
});
