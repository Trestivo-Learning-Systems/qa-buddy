import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const SAVANT = {
  baseUrl: process.env.SAVANT_BASE_URL ?? 'http://127.0.0.1:8000/v1',
  model: process.env.SAVANT_MODEL ?? 'savant-latest',
  timeoutMs: Number(process.env.SAVANT_TIMEOUT_MS ?? 60_000),
  // Set SAVANT_ALLOW_REMOTE=1 only when the endpoint is inside your private
  // network but not a private/loopback address.
  allowRemote: process.env.SAVANT_ALLOW_REMOTE === '1',
};

export function normalizeKey(raw) {
  const key = String(raw ?? '').trim();
  if (!key) throw new Error('Empty API key');
  if (/\s/.test(key)) throw new Error('API key contains whitespace');
  return key;
}

export function isLocalHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function assertLocalEndpoint(baseUrl = SAVANT.baseUrl, { allowRemote = SAVANT.allowRemote } = {}) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid Savant base URL: ${baseUrl}`);
  }
  if (!allowRemote && !isLocalHost(url.hostname)) {
    throw new Error(
      `Savant endpoint ${url.hostname} is not on the local network. ` +
        'Use a loopback/private address or set SAVANT_ALLOW_REMOTE=1.',
    );
  }
  return url;
}

/**
 * Resolution order: ephemeral env var (CI only) -> macOS Keychain -> 0600 file.
 * Returns null when nothing is configured; never logs the key.
 */
export function getSavantKey({
  account = process.env.SAVANT_API_KEY_ACCOUNT ?? 'pack',
  service = process.env.SAVANT_API_KEY_SERVICE ?? 'savant-api-key',
  file = process.env.SAVANT_API_KEY_FILE ?? resolve('data/savant-api-key'),
} = {}) {
  if (process.env.SAVANT_API_KEY) return normalizeKey(process.env.SAVANT_API_KEY);

  if (process.platform === 'darwin') {
    try {
      const key = execFileSync(
        'security',
        ['find-generic-password', '-a', account, '-s', service, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      return normalizeKey(key);
    } catch {
      // not in the Keychain - fall through to the file
    }
  }

  try {
    return normalizeKey(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function describeSavant() {
  const key = getSavantKey();
  const endpoint = assertLocalEndpoint();
  return {
    endpoint: endpoint.href,
    local: isLocalHost(endpoint.hostname),
    model: SAVANT.model,
    key: key ? `available (${key.length} chars)` : 'missing - run: npm run key:capture',
  };
}
