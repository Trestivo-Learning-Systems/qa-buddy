import { requireValid as check } from './http.mjs';

// Outbound requests only. Channel IDs and tokens always come from the server.
export function issueChannels(env = process.env, request = fetch) {
  const channels = {};
  if (env.PACK_SLACK_TOKEN && /^[CG][A-Z0-9]{5,}$/.test(env.PACK_SLACK_CHANNEL || ''))
    channels.slack = env.PACK_SLACK_CHANNEL;
  if (
    env.PACK_TEAMS_TOKEN &&
    /^[a-f\d-]{36}$/i.test(env.PACK_TEAMS_TEAM || '') &&
    /^19:[\w.-]+@thread\.[\w.-]+$/.test(env.PACK_TEAMS_CHANNEL || '')
  )
    channels.teams = env.PACK_TEAMS_CHANNEL;
  const threads = new Map();
  async function call(url, token, payload) {
    try {
      const res = await request(url, {
        method: payload ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (res.status === 429) throw new RangeError();
      if (!res.ok) throw Error();
      const data = await res.json();
      if (data.ok === false) throw Error();
      return data;
    } catch (error) {
      check(
        false,
        error instanceof RangeError
          ? 'Channel rate limit reached. Wait before checking again.'
          : 'Channel request failed. Check access, token expiry and the channel before retrying.',
        502,
      );
    }
  }

  async function handle(member, input) {
    check(member.role === 'manager' && member.admin !== false, 'Manager access required.', 403);
    const { action, provider, context, message } = input || {};
    check(Object.hasOwn(channels, provider) && typeof provider === 'string', 'Configure this channel first.');
    check(
      typeof context === 'string' && /^(campaign|question|task):[a-f0-9-]{36}$/.test(context),
      'Choose a campaign or pending question.',
    );
    const key = JSON.stringify([member.name, context, provider]);
    const channel = channels[provider];
    const slack = provider === 'slack';
    const graph =
      'https://graph.microsoft.com/v1.0/teams/' +
      env.PACK_TEAMS_TEAM +
      '/channels/' +
      encodeURIComponent(channel) +
      '/messages';
    for (const [id, entry] of threads) if (entry.until < Date.now()) threads.delete(id);
    const thread = threads.get(key);
    if (action === 'send') {
      check(!thread, 'This issue already has a thread. Check replies.', 409);
      check(
        typeof message === 'string' &&
          message.trim() &&
          message.length <= 800 &&
          !/[\x00-\x09\x0b-\x1f]/.test(message),
        'Review a message of up to 800 characters.',
      );
      check(threads.size < 500, 'Channel thread limit reached.', 429);
      const text =
        'QA Buddy · ' +
        context.split(':')[0] +
        ' ' +
        context.slice(-8) +
        '\n' +
        message.trim() +
        '\nReply in this thread. A person will review your suggestion.';
      const entry = { until: Date.now() + 86400000 };
      threads.set(key, entry);
      try {
        const data = slack
          ? await call('https://slack.com/api/chat.postMessage', env.PACK_SLACK_TOKEN, {
              channel,
              text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
              mrkdwn: false,
              unfurl_links: false,
              unfurl_media: false,
              parse: 'none',
            })
          : await call(graph, env.PACK_TEAMS_TOKEN, { body: { contentType: 'text', content: text } });
        const id = slack ? data.ts : data.id;
        check(
          typeof id === 'string' && /^\d+(\.\d+)?$/.test(id) && (!slack || data.channel === channel),
          'Could not confirm the thread. Check the channel before resending.',
          502,
        );
        entry.id = id;
        return { sent: true };
      } catch (error) {
        threads.delete(key);
        throw error;
      }
    }
    check(action === 'replies', 'Unknown channel request.');
    if (!thread?.id) return { sent: false, replies: [] };
    const query = new URLSearchParams({ channel, ts: thread.id, limit: '15' });
    const data = slack
      ? await call(
          'https://slack.com/api/conversations.replies?' + query,
          env.PACK_SLACK_READ_TOKEN || env.PACK_SLACK_TOKEN,
        )
      : await call(graph + '/' + thread.id + '/replies?$top=50', env.PACK_TEAMS_TOKEN);
    const list = slack ? data.messages : data.value;
    check(Array.isArray(list), 'Could not read thread replies.', 502);
    const replies = [];
    for (const item of list) {
      if (
        slack
          ? item.thread_ts !== thread.id || item.ts === thread.id || item.bot_id || item.subtype
          : item.replyToId !== thread.id || item.deletedDateTime || !item.from?.user
      )
        continue;
      const author = slack ? item.user : item.from.user.displayName;
      const raw = slack ? item.text : item.body?.content;
      if (typeof author !== 'string' || typeof raw !== 'string') continue;
      const plain = !slack && item.body.contentType === 'html' ? raw.replace(/<[^>]*>/g, ' ') : raw;
      const text = plain
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 800);
      if (text) replies.push({ author: author.slice(0, 100), text });
    }
    return {
      sent: true,
      replies,
      more: !!(data.has_more || data.response_metadata?.next_cursor || data['@odata.nextLink']),
    };
  }
  return { channels, handle };
}
