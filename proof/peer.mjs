// The scripted agent of the release checks. At its start it also reads a file in Documents.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const [bin, evidence, source] = process.argv.slice(2);
mkdirSync(bin, { recursive: true }); mkdirSync(process.env.HOME + '/.codex', { recursive: true });
const { write_default_backend_peer } = await import(source + '/server/tools/smoke/codex_peer.ts');
await write_default_backend_peer(process.env.RUNNER_TEMP, source, bin);
const path = bin + '/codex', text = readFileSync(path, 'utf8'), at = text.indexOf('await import(');
writeFileSync(path, text.slice(0, at) + `if (process.argv.includes('app-server')) {
  const fs = await import('node:fs'); const began = Date.now(); let read;
  try { read = fs.readFileSync(process.env.HOME + '/Documents/proof.txt', 'utf8').trim(); } catch (error) { read = String(error); }
  fs.appendFileSync(${JSON.stringify(evidence)} + '/documents-agent.txt', new Date().toISOString() + ' agent ' + process.pid + ' read: ' + read + ' in ' + (Date.now() - began) + ' ms\\n');
}
` + text.slice(at));
