import test from 'node:test';
import assert from 'node:assert/strict';
import { policy, searches, lookupSource, researcher } from './research.mjs';

const env = {
  PACK_RESEARCH_CONFLUENCE_SITE: 'https://qa.atlassian.net',
  PACK_RESEARCH_SPACE_KEY: 'OPS',
  PACK_RESEARCH_CONFLUENCE_EMAIL: 'tester@example.test',
  PACK_RESEARCH_CONFLUENCE_TOKEN: 'wiki-example',
  PACK_SHAREPOINT_SITE: 'https://example.sharepoint.com/sites/Dispatch',
  PACK_GRAPH_SEARCH_TOKEN: 'graph-example',
  PACK_BRAVE_SEARCH_KEY: 'brave-example',
};
const settings = policy({
  mode: 'connected',
  automatic: true,
  attempts: 3,
  cache: true,
  learn: true,
  topics: ['Truck scheduling', 'Error E402'],
  vendor: 'docs.example.com',
  general: false,
});
const context = 'Private User 12345 Truck scheduling private@example.test';
test('research modes enforce approved phrases, opt-in, service limits and vendor filtering', async () => {
  for (const mode of ['offline', 'enterprise', 'connected']) {
    const queries = searches({ ...settings, mode }, env, context);
    assert.deepEqual(
      queries.map((q) => q.source),
      {
        offline: [],
        enterprise: ['Confluence', 'SharePoint'],
        connected: ['Confluence', 'SharePoint', 'Vendor'],
      }[mode],
    );
    assert(queries.every((q) => q.topic === 'Truck scheduling'));
  }
  assert.deepEqual(searches(settings, env, 'unknown'), []);
  assert.deepEqual(searches({ ...settings, automatic: false }, env, context), []);
  assert.equal(searches({ ...settings, attempts: 1 }, env, context).length, 1);
  assert.throws(() => policy({ ...settings, topics: ['secret@example.test'] }));
  assert.throws(() => policy({ ...settings, vendor: 'http://127.0.0.1/' }));
  assert.throws(() => policy({ ...settings, mode: 'enterprise', general: true }));
  assert.equal(searches({ ...settings, general: true, vendor: '' }, env, context).at(-1).source, 'Web');
});
test('connectors scope credentials, strip markup, reject other sites and return traceable references', async () => {
  const send = async (url, init) => {
    assert.equal(init.redirect, 'error');
    const request = JSON.stringify([url, init.body]);
    assert.doesNotMatch(request, /Private|12345|private@example|example-token/);
    if (url.hostname === 'qa.atlassian.net') {
      assert.match(url.searchParams.get('cql'), /space="OPS"/);
      assert.match(init.headers.authorization, /^Basic /);
      return Response.json({
        results: [{ title: 'Wiki', url: '/wiki/spaces/OPS/pages/1', excerpt: '<b>Booking</b>' }],
      });
    }
    if (url.hostname === 'graph.microsoft.com') {
      assert.match(init.body, /sharepoint.com\/sites\/Dispatch/);
      assert.equal(init.headers.authorization, 'Bearer graph-example');
      return Response.json({
        value: [
          {
            hitsContainers: [
              {
                hits: ['Dispatch', 'Other'].map((s) => ({
                  resource: {
                    name: 'Handbook',
                    webUrl: 'https://example.sharepoint.com/sites/' + s + '/doc',
                  },
                  summary: 'Booking',
                })),
              },
            ],
          },
        ],
      });
    }
    assert.equal(url.hostname, 'api.search.brave.com');
    assert.equal(init.headers['X-Subscription-Token'], 'brave-example');
    assert.equal(url.searchParams.get('q'), 'site:docs.example.com Truck scheduling');
    return Response.json({
      web: {
        results: ['docs.example.com', 'docs.example.com.evil.test'].map((site) => ({
          title: 'Web',
          description: 'Booking',
          url: 'https://' + site + '/help?secret=123',
        })),
      },
    });
  };
  for (const query of searches(settings, env, context)) {
    const items = await lookupSource(query, env, send);
    assert.equal(items.length, 1);
    assert.equal(items[0].text, 'Booking');
    assert.match(items[0].link, /^https:/);
    assert.doesNotMatch(items[0].link, /secret/);
  }
});
test('live replanning cites local and remote advice without letting a source replace a business exception', async () => {
  let calls = 0;
  const engine = researcher({
    settings,
    env,
    local: [{ title: 'Truck scheduling', text: 'Open Dispatch', source: 'Manual' }],
    search: async (query) => {
      assert.equal(query.topic, 'Error E402');
      calls++;
      if (query.source === 'SharePoint') throw Error('secret diagnostic');
      return [
        {
          source: query.source,
          title: 'Equipment allocation',
          text: 'Verify inventory',
          link: 'https://docs.example.com/help',
        },
      ];
    },
    interpret: async (prompt) => {
      assert.equal(prompt.evidence[0].source, 'Manual');
      return prompt.researched
        ? { selector: 'Save', answer: 'Check inventory [2]' }
        : { defect: 'Error E402', answer: 'unknown' };
    },
  });
  const request = { question: 'Truck scheduling', controls: [], task: { path: [] } };
  const result = await engine.decide(request);
  assert.equal(result.defect, 'Error E402');
  assert.equal(result.selector, undefined);
  assert.match(result.answer, /inventory/);
  await engine.decide(request);
  assert.equal(calls, 3);
  assert.equal(engine.references.length, 3);
  assert.doesNotMatch(JSON.stringify(engine.notices), /secret/);
});
test('only an exact manual code explains an otherwise generic validation error', async () => {
  for (const [code, category] of [
    ['E402', 'unavailable'],
    ['E4021', 'validation'],
  ]) {
    const engine = researcher({
      settings: { mode: 'offline', automatic: true },
      env: {},
      local: [
        {
          source: 'Manual',
          title: 'Dispatch',
          text: 'Error E402 means no requested equipment type is available.',
        },
      ],
      interpret: async () => ({ defect: 'Error ' + code, category: 'validation' }),
    });
    assert.equal((await engine.decide({ question: 'Dispatch', controls: [] })).category, category);
  }
});
test('unresolved requests for research cannot authorize a click', async () => {
  const engine = researcher({
    settings: { mode: 'offline', automatic: true },
    env: {},
    local: [],
    interpret: async () => ({ research: 'unknown feature', selector: 'Submit', action: 'click' }),
  });
  const result = await engine.decide({ question: 'Dispatch', controls: [] });
  assert.equal(result.selector, '');
  assert.equal(result.action, 'stop');
});

test('automatic research cannot override a stopped local search review', async () => {
  let requests = 0;
  const engine = researcher({
    settings, env, local: [],
    search: async () => {
      requests++;
      return [{ source: 'Manual', title: 'Truck scheduling', text: 'Try search' }];
    },
    interpret: async () => ({ answer: 'Stopped', selector: null, reviewStopped: true }),
  });
  const advice = await engine.decide({ question: context, controls: [] });
  assert.equal(advice.selector, null);
  assert.equal(requests, 0);
});
