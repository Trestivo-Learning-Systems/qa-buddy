const central = process.argv.includes('--central') || process.env.QA_BUDDY_MODE === 'central';
import { spawn } from 'node:child_process';

const services = [
  { name: 'app', command: 'node', args: ['apps/demo-app/server.mjs'] },
  ...(central ? [] : [{ name: 'api', command: 'node', args: ['apps/api/server.mjs'] }]),
  {
    name: 'dashboard',
    command: 'node',
    args: ['apps/dashboard/server.mjs', ...(central ? ['--central'] : [])],
  },
];

const colors = { app: '\x1b[36m', api: '\x1b[35m', dashboard: '\x1b[32m' };
const reset = '\x1b[0m';
const children = [];

function prefixLines(name, stream) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) console.log(`${colors[name]}[${name}]${reset} ${line}`);
  });
}

for (const service of services) {
  const child = spawn(service.command, service.args, { stdio: ['ignore', 'pipe', 'pipe'] });
  prefixLines(service.name, child.stdout);
  prefixLines(service.name, child.stderr);
  child.on('exit', (code, signal) => {
    console.log(`${colors[service.name]}[${service.name}]${reset} exited with code ${code}`);
    // The outer launcher can only recover if an unexpected service failure is
    // distinguishable from a requested Ctrl+C/Stop QA Buddy shutdown.
    shutdown(stopping ? 0 : 1, signal || code);
  });
  children.push(child);
}

console.log(`demo app:  http://127.0.0.1:${process.env.APP_PORT || 4173}`);
if (!central) console.log(`results API: http://127.0.0.1:${process.env.API_PORT || 4174}/api/summary`);
if (central) console.log('Central dashboard · ' + process.env.PACK_CENTRAL_ORIGIN);
else console.log(`dashboard: http://127.0.0.1:${process.env.DASHBOARD_PORT || 4175}`);
console.log('Ctrl+C to stop all services.');

let stopping = false;
let exitCode = 0;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(exitCode), 200);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
