import test from 'node:test';
import assert from 'node:assert/strict';
import { captureBytes, statusText } from './support.js';

test('issue status labels remain readable and preserve unknown server states', () => {
  assert.equal(statusText('fixing'), 'Fix in progress');
  assert.equal(statusText('release_pending'), 'release pending');
});

test('only a complete PNG data URL can be considered as a reviewed capture', () => {
  assert.equal(captureBytes('data:image/png;base64,AAAA'), 3);
  assert.equal(captureBytes('data:image/jpeg;base64,AAAA'), 0);
  assert.equal(captureBytes('data:image/png;base64,not valid'), 0);
  assert.equal(captureBytes(''), 0);
});
