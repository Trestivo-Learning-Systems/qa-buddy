import { gapsFor } from './gaps.js';

const $ = (selector) => document.querySelector(selector);
function node(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(label, handler) {
  const el = node('button', label, 'light');
  el.type = 'button';
  el.onclick = handler;
  return el;
}
function summary(c, gaps) {
  const redact = (text) =>
    text?.replace(/(fill [^|\n]+? = )[^|\n]*/gi, '$1[hidden]').replace(/upload [^|\n]+/gi, 'upload [hidden]');
  return JSON.stringify(
    {
      phase: c.phase,
      mode: c.mode,
      kind: c.kind,
      roles: c.profiles,
      pending: redact(c.pending?.step),
      lastRound: c.result && {
        passed: c.result.passed,
        failed: c.result.failed,
        failedSteps: c.result.failures
          ?.slice(0, 5)
          .map((test) => redact(test.steps?.find((s) => s.status === 'failed')?.step)),
      },
      gaps: gaps.map((gap) => redact(gap.title)),
      script: redact(c.script).slice(0, 10000),
    },
    null,
    2,
  ).slice(0, 18000);
}
export function localAnswer(question, context, gaps) {
  const gap =
    gaps.find((g) => question.includes(g.title) && question.includes(g.reason)) ||
    gaps.find((g) => question.includes(g.title)) ||
    gaps[0];
  const result = context.result;
  if (/^(add|append):\s*/i.test(question))
    return {
      answer: 'Review this scenario before adding it.',
      proposal: question.replace(/^(add|append):\s*/i, ''),
    };
  if (/pending|approve|running|current step/i.test(question) && context.pending)
    return {
      answer:
        'Waiting for your decision on ' +
        context.pending.step +
        '. Confirm the target and test data before approving. Abort if the action is unexpected.',
    };
  if (/fail|result|status|happen|heal/i.test(question)) {
    const failure = result?.failures?.[0];
    return {
      answer: result
        ? `Last round: ${result.passed} passed, ${result.failed} failed, ${result.healed?.length || 0} auto-healed steps. ${failure?.error?.message || ''}`
        : 'Current stage: ' + context.phase + '. No completed round is available.',
    };
  }
  if (gap)
    return {
      answer:
        gap.title +
        '. ' +
        gap.reason +
        (gap.proposal ? '' : ' Enter a scenario below or select a configured AI provider for a draft.'),
      proposal: gap.proposal,
    };
  return {
    answer:
      'No matching gap rule fired. This does not prove full coverage. Ask about status, type “Add: see Expected text”, or select a configured model for a free-form question.',
  };
}

export function mountAdvisor({ api, apply, supervise }) {
  const panel = $('#advisor');
  const provider = $('#advisorProvider');
  const conversation = $('#conversation');
  const proposal = $('#proposal');
  const gapBox = node('aside', '', 'card gapBox');
  let context,
    gaps = [],
    history = [],
    generation = 0,
    fingerprint;
  function reset() {
    generation++;
    history = [];
    conversation.replaceChildren();
    proposal.value = '';
    provider.value = 'Local';
    $('#askTest').disabled = false;
    $('#advisorNotice').textContent = '';
    $('#question').value = '';
    $('#shareContext').open = false;
  }
  function open(gap) {
    panel.hidden = false;
    if (gap) {
      generation++;
      $('#askTest').disabled = false;
      $('#question').value = 'How should I test this? ' + gap.title + '. ' + gap.reason;
      proposal.value = gap.proposal || '';
      $('#advisorNotice').textContent = gap.proposal ? 'Review the suggested steps below.' : '';
    }
    $('#question').focus();
  }
  $('#closeAdvisor').onclick = () => {
    panel.hidden = true;
  };
  $('#clearAdvisor').onclick = reset;
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') panel.hidden = true;
  });
  function update(next, host, providers) {
    if (!next) {
      generation++;
      context = null;
      gapBox.remove();
      panel.hidden = true;
      return;
    }
    if (context?.key !== next.key) reset();
    context = next;
    if (providers && provider.options.length === 1) {
      for (const p of providers.filter((p) => p.enabled && p.name !== 'Local'))
        provider.add(new Option(p.name, p.name));
    }
    $('#advisorPhase').textContent = next.name + ' · ' + next.phase;
    $('#applyProposal').textContent = next.item ? 'Review in a new campaign' : 'Add to review draft';
    const live = $('#liveStep');
    if (live.dataset.token !== (next.pending?.token || '')) {
      live.replaceChildren();
      live.dataset.token = next.pending?.token || '';
      if (next.pending) {
        const { token, step } = next.pending;
        const decide = async (approve) => {
          if (token !== context?.pending?.token) return;
          try {
            await supervise(token, approve);
          } catch (error) {
            $('#advisorNotice').textContent = error.message;
          }
        };
        live.append(
          node('strong', 'Waiting · ' + step),
          button('Abort run', () => decide(false)),
          next.pending.choices
            ? button('Review choices', () => {
                panel.hidden = true;
                $('#decisionChoice')?.focus();
              })
            : button('Approve step', () => decide(true)),
        );
      }
    }
    gaps = gapsFor(next);
    $('#sharedText').textContent = summary(next, gaps);
    const key = JSON.stringify([next.key, gaps, next.phase]);
    if (key !== fingerprint) {
      fingerprint = key;
      const title = node('div', '', 'gapHeader');
      title.append(
        node('h2', 'Testing gaps'),
        button('Ask AI', () => open()),
      );
      gapBox.replaceChildren(
        title,
        node(
          'small',
          gaps.length
            ? 'Potential gaps · highest impact first · local analysis'
            : 'No gaps detected by local rules. Review business requirements for other risks.',
        ),
      );
      gaps.forEach((gap, index) => {
        const row = node('div', '', 'gapRow');
        const body = node('div', '');
        body.append(
          node('strong', index + 1 + '. ' + (gap.score >= 85 ? 'High' : 'Medium') + ' · ' + gap.title),
          node('small', gap.reason),
        );
        if (gap.proposal) body.append(node('code', gap.proposal));
        row.append(
          body,
          button(gap.proposal ? 'Review' : 'Discuss', () => open(gap)),
        );
        gapBox.append(row);
      });
    }
    if (host && gapBox.parentElement !== host) host.append(gapBox);
  }
  function message(who, text) {
    const entry = node('p', '');
    entry.append(node('strong', who + ' · '), document.createTextNode(text));
    conversation.append(entry);
    conversation.scrollTop = conversation.scrollHeight;
  }
  $('#askForm').onsubmit = async (event) => {
    event.preventDefault();
    const question = $('#question').value.trim();
    if (!question || !context) return;
    const agent = provider.value;
    const request = ++generation;
    $('#askTest').disabled = true;
    $('#advisorNotice').textContent = 'Checking…';
    message('You', question);
    try {
      const reply =
        agent === 'Local'
          ? localAnswer(question, context, gaps)
          : await api('advisor', {
              question,
              agent,
              context: $('#sharedText').textContent,
              history: history.slice(-6),
            });
      if (generation !== request) return;
      history.push(question, reply.answer.slice(0, 2000));
      message(agent, reply.answer);
      $('#question').value = '';
      proposal.value = reply.proposal || '';
      $('#advisorNotice').textContent = '';
    } catch (error) {
      if (generation === request) $('#advisorNotice').textContent = error.message;
    } finally {
      if (generation === request) $('#askTest').disabled = false;
    }
  };
  provider.onchange = () => {
    generation++;
    $('#askTest').disabled = false;
    $('#advisorNotice').textContent = '';
    history = [];
    $('#shareContext').open = provider.value !== 'Local';
  };
  $('#applyProposal').onclick = async function () {
    if (!context || !proposal.value.trim()) return;
    this.disabled = true;
    const current = context;
    try {
      await apply(current, proposal.value.trim(), () => current.key === context?.key);
      proposal.value = '';
      panel.hidden = true;
    } catch (error) {
      $('#advisorNotice').textContent = error.message;
    } finally {
      this.disabled = false;
    }
  };
  return { update, reset };
}
