import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireValid as check } from '../api/http.mjs';

function normalize(value) {
  if (typeof value !== 'string' || value.includes('%')) return;
  const ip = value.trim();
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) === 6) return new URL('https://[' + ip + ']').hostname.slice(1, -1);
}

export function interfaces(source = networkInterfaces()) {
  const seen = new Set();
  const items = [];
  for (const [name, entries] of Object.entries(source)) {
    for (const entry of entries || []) {
      const address = normalize(entry.address);
      // Link-local IPv6 requires an interface scope. Never infer a zone or use a wildcard.
      if (!address || /^(?:0\.0\.0\.0$|::$|::ffff:|fe[89ab]|ff)/.test(address) || seen.has(address)) continue;
      seen.add(address);
      items.push({ name, address, internal: entry.internal });
    }
  }
  return items.sort((a, b) => Number(b.internal) - Number(a.internal) || a.address.localeCompare(b.address));
}

export function validateAddresses(values, available = interfaces()) {
  check(Array.isArray(values) && values.length, 'Select at least one server address.');
  const addresses = values.map(normalize);
  for (const address of addresses) {
    check(address, 'Choose IP addresses listed on this server.');
    check(
      available.some((row) => row.address === address),
      'Server address ' +
        address +
        ' is unavailable. Check the interface or run npm run setup:central -- --addresses.',
    );
  }
  return [...new Set(addresses)];
}

export async function configuredAddresses(env, directory = 'data') {
  if (env.PACK_CENTRAL_BIND) {
    const values = env.PACK_CENTRAL_BIND.split(',');
    // Preserve an explicit all-interface deployment setting, never offer it in the picker.
    if (values.length === 1 && ['0.0.0.0', '::'].includes(values[0])) return values;
    return validateAddresses(values);
  }
  let raw;
  try {
    raw = await readFile(join(directory, 'central-bind.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return validateAddresses(['127.0.0.1']);
  }
  return validateAddresses(JSON.parse(raw));
}

export async function saveAddresses(env, selected, directory = 'data') {
  check(!env.PACK_CENTRAL_BIND, 'This deployment sets PACK_CENTRAL_BIND on the server.', 409);
  const addresses = validateAddresses(selected);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'central-bind.json');
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(addresses) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return addresses;
}

export async function listenHTTPS({ tls, hosts, port }, handler) {
  const servers = [];
  let ready = false;
  try {
    for (const host of hosts) {
      const server = createServer(tls, (req, res) => {
        if (ready) return handler(req, res);
        res.writeHead(503).end();
      });
      servers.push(server);
      server.listen({ host, port });
      await once(server, 'listening');
    }
    ready = true;
    return servers;
  } catch (error) {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
    throw Error(
      'Could not listen on ' +
        hosts[servers.length - 1] +
        ' port ' +
        port +
        ' (' +
        error.code +
        '). Check all selected addresses.',
      { cause: error },
    );
  }
}
