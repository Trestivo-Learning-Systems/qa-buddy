function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(label, fn, light = true) {
  const el = element('button', label);
  el.type = 'button';
  if (light) el.className = 'light';
  el.onclick = fn;
  return el;
}

export function discussion(host, api, channels, context, useHint) {
  if (!channels) return;
  const panel = element('details', '');
  panel.className = 'issueDiscussion';
  panel.append(element('summary', 'Optional · Ask in Slack or Microsoft Teams'));
  host.append(panel);
  if (!Object.keys(channels).length) {
    panel.append(
      element(
        'p',
        'No channels connected. A manager can configure Slack or Teams on the API server. Dashboard feedback works without either service.',
      ),
    );
    return;
  }
  panel.append(
    element(
      'p',
      'Only the message you write and a short issue reference will be sent. Exclude secrets and personal data. Replies are suggestions only.',
    ),
  );
  for (const [provider, channel] of Object.entries(channels)) {
    const name = provider === 'slack' ? 'Slack' : 'Microsoft Teams';
    const group = element('fieldset', '');
    const draft = element('textarea', '');
    draft.maxLength = 800;
    draft.placeholder = 'Describe the issue and ask a specific question…';
    draft.setAttribute('aria-label', 'Message for ' + name);
    const status = element('p', '');
    status.setAttribute('role', 'status');
    const replies = element('div', '');
    const send = button('Send to ' + name, () => request('send'));
    const read = button('Check replies', () => request('replies'));
    async function request(action) {
      const message = draft.value.trim();
      if (action === 'send' && !message) {
        status.textContent = 'Write a message first.';
        return;
      }
      draft.disabled = send.disabled = read.disabled = true;
      status.textContent = action === 'send' ? 'Sending…' : 'Checking this thread…';
      try {
        const result = await api('studio/issues', {
          action,
          context,
          provider,
          ...(action === 'send' ? { message } : {}),
        });
        if (!group.isConnected) return;
        if (result.sent) draft.hidden = send.hidden = true;
        if (action === 'send') {
          status.textContent = 'Sent. Check replies here after someone answers in the thread.';
          return;
        }
        replies.replaceChildren();
        status.textContent = !result.sent
          ? 'No active thread for this issue.'
          : result.more
            ? 'More replies are available in the channel.'
            : result.replies.length
              ? 'Replies for review'
              : 'No replies yet.';
        for (const { author, text } of result.replies) {
          replies.append(element('p', author + ' · ' + text));
          if (useHint && text.length <= 400)
            replies.append(button('Copy into hint for review', () => useHint(text)));
        }
      } catch (error) {
        status.textContent = error.message;
      } finally {
        draft.disabled = send.disabled = read.disabled = false;
      }
    }
    group.append(element('legend', name + ' · ' + channel), draft, send, read, status, replies);
    panel.append(group);
  }
}

// Keep the answer local until the operator explicitly selects a control or sends a hint.
export function askOperator(host, api, channels, clarification, task, signal) {
  return new Promise((resolve) => {
    const { id, options } = clarification;
    const hint = element('input', '');
    hint.maxLength = 400;
    hint.placeholder = 'For example, look under Operations instead of Reports';
    const label = element('label', 'What should QA Buddy look for next?');
    label.append(hint);
    const finish = (value) => {
      signal.removeEventListener('abort', cancel);
      host.hidden = true;
      host.replaceChildren();
      resolve(value);
    };
    const cancel = () => finish(null);
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    const proposal = clarification.proposal;
    host.replaceChildren(
      element('h3', proposal ? 'Review the proposed sandbox action' : 'Waiting for your guidance'),
    );
    if (proposal) {
      host.append(
        element('strong', proposal),
        element(
          'p',
          'Check the selected record and active window. Approve this action only if both are correct.',
        ),
        button('Approve this action', () => finish({ approval: id }), false),
      );
    }
    host.append(
      element(
        'p',
        'Respond within five minutes. Hints go to the approved models. Never include credentials or private data.',
      ),
      label,
      button(
        'Send hint to AI',
        () => {
          if (hint.value.trim()) finish({ id, hint: hint.value.trim() });
          else hint.focus();
        },
        !!proposal,
      ),
      button('Recheck screen', () => finish({ id, hint: '' })),
    );
    if (options.length) {
      const field = element('label', 'Or choose a verified control');
      const select = element('select', '');
      select.append(new Option('Select a control…', ''));
      options.forEach((name, i) => select.append(new Option(name, String(i))));
      const normal = task ? 'Review proposed click' : 'Click selected control';
      const choose = button(normal, () => {
        if (select.value !== '')
          finish({ id, choice: Number(select.value), confirmKey: clarification.keys?.[select.value] });
      });
      choose.disabled = true;
      select.onchange = () => {
        choose.disabled = select.value === '';
        const key = clarification.keys?.[select.value];
        choose.textContent = key ? 'I see ' + key + ' for this destination · Send once' : normal;
      };
      field.append(select);
      host.append(field, choose);
    }
    host.append(button('Stop here', cancel));
    discussion(host, api, channels, 'question:' + id, (text) => {
      hint.value = text;
      hint.focus();
    });
    host.hidden = false;
    host.scrollIntoView({ block: 'nearest' });
    hint.focus({ preventScroll: true });
  });
}
