import test from 'node:test';
import assert from 'node:assert/strict';
import { issueChannels } from './issue-channels.mjs';
import { randomUUID } from 'node:crypto';

const env = {
  PACK_SLACK_CHANNEL: 'CABC123',
  PACK_SLACK_TOKEN: 'secret1',
  PACK_SLACK_READ_TOKEN: 'secret2',
  PACK_TEAMS_TEAM: randomUUID(),
  PACK_TEAMS_CHANNEL: '19:example@thread.tacv2',
  PACK_TEAMS_TOKEN: 'secret3',
};
const manager = { role: 'manager', name: 'test' };
for (const provider of ['slack', 'teams'])
  test(provider + ' binds replies to the sending manager and thread', async () => {
    const slack = provider === 'slack';
    const requests = [];
    const service = issueChannels(env, async (url, options) => {
      requests.push({ url, ...options });
      if (options.method === 'POST')
        return Response.json(
          slack ? { ok: true, channel: env.PACK_SLACK_CHANNEL, ts: '123.4' } : { id: '321' },
        );
      return Response.json(
        slack
          ? {
              messages: [
                { user: 'test', text: 'parent', ts: '123.4' },
                { user: 'test', text: 'unrelated', ts: '567', thread_ts: '456' },
                { user: 'test', text: 'Try Reports', ts: '125', thread_ts: '123.4' },
              ],
            }
          : {
              value: [
                {
                  from: { user: { displayName: 'test' } },
                  replyToId: '321',
                  body: { contentType: 'html', content: '<p>Try Reports</p>' },
                },
                { from: { user: { displayName: 'test' } }, replyToId: '123', body: { content: 'unrelated' } },
              ],
            },
      );
    });
    const input = {
      provider,
      context: 'question:' + randomUUID(),
      action: 'send',
      message: 'Which tab?',
      image: 'PRIVATE',
      goal: 'PRIVATE',
    };
    for (const role of ['tester', 'viewer']) await assert.rejects(service.handle({ role }, input), /Manager/);
    assert.equal(requests.length, 0);
    await service.handle(manager, input);
    await assert.rejects(service.handle(manager, input), /already/);
    assert.doesNotMatch(requests[0].body, /PRIVATE|secret/);
    assert.match(requests[0].body, /Which tab/);
    input.action = 'replies';
    assert.equal((await service.handle({ ...manager, name: 'another' }, input)).sent, false);
    const result = await service.handle(manager, input);
    assert.deepEqual(result.replies, [{ author: 'test', text: 'Try Reports' }]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].headers.authorization, slack ? 'Bearer secret2' : 'Bearer secret3');
    assert.match(
      requests[1].url,
      slack ? /conversations\.replies\?channel=CABC123&ts=123\.4/ : /messages\/321\/replies/,
    );
    assert.equal(requests[1].redirect, 'error');
  });
test('channels are disabled by default and errors never return upstream content', async () => {
  assert.deepEqual(issueChannels({}).channels, {});
  const service = issueChannels(env, async () => {
    throw Error('TOKEN');
  });
  await assert.rejects(
    service.handle(manager, {
      provider: 'teams',
      context: 'campaign:' + randomUUID(),
      message: 'test',
      action: 'send',
    }),
    (e) => !e.message.includes('TOKEN') && e.status === 502,
  );
});
