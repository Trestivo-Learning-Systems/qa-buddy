#!/usr/bin/env node
// Synthetic Windows pipe peer. No desktop access.
const { readFileSync } = require('node:fs');
let mode,
  backend,
  screen = 'a';
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { requestId, op, path, poll, choice, name, backend: provider } = JSON.parse(line);
    if (op === 'launch') {
      mode = readFileSync(path, 'utf8');
      backend = provider;
    }
    const reply = { op, requestId, ok: true, candidates: 1, backend, elapsedMs: 501 };
    if (op === 'close') reply.cleanup = mode === 'unclean' ? 'unverified' : 'closed';
    else if (op === 'launch' && poll) reply.pending = true;
    else if (op === 'discover' && mode === 'slow') reply.pending = true;
    else if (op === 'discover' && mode === 'ambiguous' && !choice) {
      reply.pending = true;
      reply.choices = [
        { number: 1, active: true },
        { number: 2, active: false },
      ];
    } else if (op === 'inspect' && mode === 'corrupt') {
      return console.log('A PRIVATE startup diagnostic');
    } else if (op === 'click') {
      if (name === '@id:Open') screen = 'b';
      else if (name === '@id:Cancel') screen = 'a';
      else Object.assign(reply, { ok: false, error: 'Unknown control' });
    } else if (op === 'screenshot') {
      throw Error('Learning must not capture the desktop.');
    } else {
      const id = screen === 'b' ? 'Cancel' : mode === 'drift' ? 'New' : 'Open';
      Object.assign(reply, {
        pending: false,
        text: 'PRIVATE field value',
        windowIdentity: screen.repeat(64),
        partial: mode === 'partial',
        windowToken: screen === 'a' ? '1' : '2',
        controls: [
          {
            name: mode === 'rename' ? 'New label' : id,
            enabled: true,
            role: 'button',
            controlType: 'Button',
            automationId: id,
            selector: '@id:' + id,
          },
          { name: 'PRIVATE text', enabled: true, role: 'text', automationId: '' },
        ],
      });
    }
    process.stderr.write('A PRIVATE diagnostic\n');
    process.stdout.write('\r\n' + JSON.stringify(reply) + '\n');
  });
