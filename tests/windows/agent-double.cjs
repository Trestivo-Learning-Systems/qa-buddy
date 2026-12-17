#!/usr/bin/env node
// Synthetic Windows pipe peer. No desktop access.
const { readFileSync } = require('node:fs');
let mode,
  backend,
  screen = 'a',
  identityReads = 0,
  paused = false,
  selected = false,
  offered = false,
  choiceBase = 0;
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { requestId, op, path, poll, choice, name, backend: provider, marker, expected } = JSON.parse(line);
    if (op === 'launch') {
      mode = readFileSync(path, 'utf8');
      backend = provider;
    }
    const reply = { op, requestId, ok: true, candidates: 1, backend, elapsedMs: 501 };
    if (op === 'close') reply.cleanup = mode === 'unclean' ? 'unverified' : 'closed';
    else if (op === 'launch' && poll) reply.pending = true;
    else if (op === 'windows') {
      offered = true;
      selected = false;
      choiceBase += 2;
      reply.candidates = 2;
      reply.choices = [
        { number: choiceBase - 1, active: false, title: 'PRIVATE' },
        { number: choiceBase, active: true },
      ];
    } else if (op === 'selectWindow') {
      if (!offered || choice !== choiceBase)
        Object.assign(reply, { ok: false, focusRequired: true, error: 'Window set changed.' });
      else {
        selected = true;
        screen = 'b';
        Object.assign(reply, { candidates: 2, windowToken: '2' });
      }
      offered = false;
    } else if (op === 'lookup') {
      if (name === '@id:Open' || name === 'Outside' || name === '@id:Outside')
        reply.detail = { controlType: 'Button', enabled: true, patterns: ['Invoke'] };
      else Object.assign(reply, { ok: false, error: 'No unique visible control.' });
    } else if (op === 'contains') reply.matched = name === 'Off-list text';
    else if (op === 'shortcut' || op === 'submit') {
      if (mode === 'multi') {
        screen = 'b';
        Object.assign(reply, { ok: false, focusRequired: true, error: 'Window set changed.' });
      }
      const blocked = {
        'blocked-result': 'intermediateHidden',
        'unowned-result': 'intermediateOwnerAbsent',
        'other-owner-result': 'intermediateOwnerDifferent',
      }[mode];
      if (blocked && op === 'submit')
        Object.assign(reply, {
          ok: false,
          error: 'PRIVATE contents',
          identityReason: blocked,
          destinationStatus: mode === 'blocked-result' ? 'observed' : 'unknown',
        });
      if (mode === 'expired-result' && op === 'submit') screen = 'b';
      Object.assign(reply, { scans: 2, scanMs: 6000 });
      reply.matched =
        expected === '@id:ResultsPanel' && (op === 'shortcut' ? name === 'F8' : name === '@id:SearchButton');
    } else if (op === 'activate-fill') {
      if (name !== '@id:SearchInput') Object.assign(reply, { ok: false, error: 'Wrong edit.' });
    } else if (op === 'identity') {
      identityReads++;
      if (identityReads === 1) {
        Object.assign(reply, { ok: false, focusRequired: true, error: 'Focus the approved window.' });
      } else if (mode.endsWith('-result')) {
        Object.assign(reply, {
          matched: screen === 'a',
          identityReason: screen === 'a' ? 'matched' : 'expired',
          windowToken: '1',
        });
      } else if (mode === 'multi' || mode === 'badselection') {
        if (screen === 'b' && !selected)
          Object.assign(reply, { ok: false, focusRequired: true, error: 'Window set changed.' });
        else
          Object.assign(reply, {
            candidates: selected ? 2 : 1,
            selected,
            windowToken: selected ? '2' : '1',
            matched: marker === 'Verified operator' && (!selected || mode === 'multi'),
            identityReason: !selected ? 'matched' : mode === 'multi' ? 'ownerMatched' : 'ownerThread',
          });
      } else if (mode === 'handoff' && screen === 'b' && !paused) {
        paused = true;
        Object.assign(reply, { ok: false, focusRequired: true, error: 'Focus the approved window.' });
      } else {
        Object.assign(reply, {
          // Returning to screen A after Cancel simulates a different account.
          matched:
            mode === 'handoff' &&
            marker === 'Verified operator' &&
            identityReads >= 3 &&
            !(paused && screen === 'a'),
          windowToken: identityReads >= 3 ? '2' : '1',
          truncated: true,
          partial: true,
        });
      }
    } else if (op === 'snapshot' && mode === 'focus' && screen === 'b' && !paused) {
      paused = true;
      Object.assign(reply, { ok: false, focusRequired: true, error: 'Focus the approved window.' });
    } else if (op === 'discover' && mode === 'slow') reply.pending = true;
    else if (op === 'discover' && mode === 'ambiguous' && !choice) {
      reply.pending = true;
      reply.choices = [
        { number: 1, active: true },
        { number: 2, active: false },
      ];
    } else if (op === 'inspect' && mode === 'corrupt') {
      return console.log('A PRIVATE startup diagnostic');
    } else if (op === 'click') {
      if (name === '@id:Open' || name === '@id:Outside') screen = 'b';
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
        truncated: mode === 'crowded',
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
