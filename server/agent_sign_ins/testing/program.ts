/** A stand-in for the program of OpenCode, with the commands of its sign-in. Each token is invented. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';

interface Orders {
  readonly version: string;
  readonly token_seconds: number;
  /**
   * `broken`: it ends with an error that holds the token. `refused`: it gives the old one again.
   * `slow`: the old one is used up for a second before it saves the new one.
   */
  readonly renewal: 'works' | 'broken' | 'refused' | 'slow';
}
const PROGRAM = `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
const beside = (name) => new URL(name, import.meta.url);
const orders = JSON.parse(readFileSync(beside('orders.json'), 'utf8'));
const args = process.argv.slice(2).join(' ');
appendFileSync(beside('calls'), args + '\\n');
const folder = join(process.env.XDG_DATA_HOME, 'opencode');
const file = join(folder, 'login.json');
const save = (access) => {
  mkdirSync(folder, { recursive: true });
  const expires = Date.now() + orders.token_seconds * 1000;
  const metadata = { email: 'person@example.invalid' };
  const value = { methodID: 'chatgpt-token-sharing', access, expires, metadata };
  writeFileSync(file, JSON.stringify([{ id: 'login', value }]), { mode: 0o644 });
};
const token = () => 'invented-' + crypto.randomUUID();
if (args === '--version') console.log(orders.version);
else if (args.startsWith('auth login')) {
  const server = createServer((request, response) => {
    response.end();
    save(token());
    process.exit(0);
  }).listen(0, '127.0.0.1', () => {
    const redirect_uri = 'http://127.0.0.1:' + server.address().port + '/auth/callback';
    const asked = new URLSearchParams({ redirect_uri, state: crypto.randomUUID() });
    console.log('Open https://auth.openai.com/api/accounts/authorize?' + asked + '\\nWaiting');
  });
} else if (args.startsWith('auth export')) {
  const saved = readFileSync(file, 'utf8');
  if (JSON.parse(saved)[0].value.expires < Date.now() + 5 * 60_000) {
    appendFileSync(beside('calls'), 'renewal\\n');
    if (orders.renewal === 'broken') {
      console.error(saved);
      process.exit(1);
    }
    if (orders.renewal === 'slow') await new Promise((done) => setTimeout(done, 1000));
    if (orders.renewal !== 'refused') save(token());
  }
  console.log(readFileSync(file, 'utf8'));
}
`;
export function open_test_program() {
  const root = mkdtempSync(join(tmpdir(), 'panels-program-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}');
  writeFileSync(join(bin, 'opencode'), PROGRAM, { mode: 0o755 });
  let orders: Orders = { version: '2.6.7', token_seconds: 3600, renewal: 'works' };
  const order = (change: Partial<Orders>): void => {
    orders = { ...orders, ...change };
    writeFileSync(join(bin, 'orders.json'), JSON.stringify(orders));
  };
  order({});
  return {
    order,
    host: {
      folder: join(root, 'agent-sign-ins'),
      environment: { PATH: bin, HOME: root },
      child_processes: new ChildProcesses(),
      one_shot_children: new OneShotChildren(),
    },
    calls: (start: string): number =>
      existsSync(join(bin, 'calls'))
        ? readFileSync(join(bin, 'calls'), 'utf8')
            .split('\n')
            .filter((call) => call.startsWith(start)).length
        : 0,
    /** The address where the browser of a person ends after the page at `address`. */
    person_signs_in(address: string): string {
      const asked = new URL(address).searchParams;
      return `${asked.get('redirect_uri')}?code=invented&state=${asked.get('state')}`;
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
