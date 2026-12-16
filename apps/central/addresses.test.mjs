import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  interfaces,
  validateAddresses,
  configuredAddresses,
  saveAddresses,
  listenHTTPS,
} from './addresses.mjs';

test('bind picker normalizes local addresses and excludes ambiguous IPv6 scope and unspecified addresses', () => {
  const available = interfaces({
    lab: [{ address: '192.0.2.4' }, { address: '0.0.0.0' }, { address: 'fe80::1' }, { address: '::' }],
    other: [{ address: '192.0.2.4' }, { address: '::ffff:c000:204' }, { address: '2001:db8::1' }],
  });
  const selection = validateAddresses(['192.0.2.4', ' 2001:0db8::1 ', '192.0.2.4'], available);
  assert.deepEqual(selection, ['192.0.2.4', '2001:db8::1']);
  assert.equal(available.length, 2);
  for (const invalid of [
    [],
    ['0.0.0.0'],
    ['::'],
    ['fe80::1%lo'],
    ['192.0.2.4', '192.0.2.5'],
    ['localhost'],
    [null],
  ])
    assert.throws(() => validateAddresses(invalid, available));
});

test('local address settings default to loopback, survive restart and respect deployment pins', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qa-addresses-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(await configuredAddresses({}, root), ['127.0.0.1']);
  const addresses = interfaces()
    .filter((row) => row.internal)
    .map((row) => row.address);
  await saveAddresses({}, addresses, root);
  assert.deepEqual(await configuredAddresses({}, root), addresses);
  const override = { PACK_CENTRAL_BIND: '127.0.0.1' };
  assert.deepEqual(await configuredAddresses(override, root), ['127.0.0.1']);
  assert.deepEqual(await configuredAddresses({ PACK_CENTRAL_BIND: addresses.join(', ') }, root), addresses);
  await assert.rejects(saveAddresses(override, addresses, root), /deployment/);
  await writeFile(join(root, 'central-bind.json'), '["127.0.0.1","invalid"]');
  await assert.rejects(configuredAddresses({}, root), /Choose IP/);
  await assert.rejects(configuredAddresses({ PACK_CENTRAL_BIND: '0.0.0.0,127.0.0.1' }, root));
});

test('failure on the second listener closes the first before startup fails', async (t) => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  probe.close();
  await once(probe, 'close');
  await assert.rejects(
    listenHTTPS({ hosts: ['127.0.0.1', '127.0.0.1'], port, tls: {} }, () => {}),
    /EADDRINUSE/,
  );
  const retry = createServer().listen(port, '127.0.0.1');
  t.after(() => retry.close());
  await once(retry, 'listening');
});
