import { readFileSync } from 'node:fs';
const [url, publication] = process.argv.slice(2);
const target = JSON.parse(readFileSync(publication, 'utf8')); const sha = target.manifest.app_sha;
const build = target.parts.machines['darwin-arm64'].build_id;
const read = () => fetch(url + '/api/updates', { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const wait = async (name, test, seconds = 420) => { const until = Date.now() + seconds * 1000; let s;
  while (Date.now() < until) { s = await read(); if (s && test(s)) { console.log(name, new Date().toISOString()); return s; } await new Promise((r) => setTimeout(r, 1000)); }
  console.log('TIMEOUT', name, JSON.stringify({ app_sha: s?.app_sha, state: s?.state, available: s?.available?.app_sha, attempt: s?.attempt, machines: s?.machines, actions: s?.allowed_actions }, null, 1)); process.exit(1); };
const start = await wait('the home found the release', (s) => s.available?.app_sha === sha && s.allowed_actions?.length);
console.log('from', start.app_sha, 'to', sha, start.allowed_actions);
const r = await fetch(url + '/api/updates/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_sha: sha }) });
console.log('install', r.status, r.ok ? '' : await r.text());
await wait('the home runs the release', (s) => s.app_sha === sha && s.attempt?.state === 'done');
const end = await wait('the machine code runs the release', (s) => s.machines?.length && s.machines.every((m) => m.state === 'current' && m.build_id === build));
console.log(JSON.stringify(end.machines));
