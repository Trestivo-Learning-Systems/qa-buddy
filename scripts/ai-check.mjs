import { describeSavant, getSavantKey } from '../packages/ai-gateway/config.mjs';

const info = describeSavant();
console.log('Savant configuration');
console.log(`  endpoint : ${info.endpoint}`);
console.log(`  local    : ${info.local ? 'yes' : 'no (SAVANT_ALLOW_REMOTE=1)'}`);
console.log(`  model    : ${info.model}`);
console.log(`  key      : ${info.key}`);

if (!getSavantKey()) process.exit(1);

try {
  const res = await fetch(`${info.endpoint.replace(/\/$/, '')}/models`, {
    headers: { authorization: `Bearer ${getSavantKey()}` },
    signal: AbortSignal.timeout(5000),
  });
  console.log(`  reachable: ${res.ok ? 'yes' : `no (HTTP ${res.status})`}`);
} catch {
  console.log('  reachable: no (endpoint not running - key storage is still configured)');
}
