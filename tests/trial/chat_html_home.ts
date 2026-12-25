/** A private test home with the invented chats. It answers each message, and stops with its process.
 *  node tests/trial/chat_html_home.ts */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateEnvironment, REPO_ROOT, restartServer, startServer, stopServer, type ServerHandle } from '../e2e/support/server.ts';
import { chats } from './chat_html_samples.ts';

const now = new Date().toISOString().slice(0, 19);
/** The name of the address in front of this home, such as the one of Tailscale. */
const name = process.env.CHAT_HTML_HOME_NAME && { PLAN_HOME_NAME: process.env.CHAT_HTML_HOME_NAME };
/** The folder of a home that stopped. It starts again with its chats, at its old port. */
const stopped = process.env.CHAT_HTML_STOPPED_HOME;
const saved = stopped ? JSON.parse(readFileSync(process.env.CHAT_HTML_HOME_FILE!, 'utf8')) : null;
async function startAgain(root: string, base: string): Promise<ServerHandle> {
  const port = Number(new URL(base).port);
  const dbPath = join(root, 'chat-html-trial.db');
  const environment = { ...privateEnvironment(root), PLAN_DB_PATH: dbPath, PLAN_PORT: String(port), PLAN_SERVER_URL: base,
    PLAN_SERVER_CONTROL_SOCKET: join(mkdtempSync(join(tmpdir(), 'ps-')), 'control.sock'), PLAN_FAKE_NOW: now, ...name };
  const process_that_ended = { exitCode: 0, signalCode: null, spawnargs: ['', join(REPO_ROOT, 'server/test_host.ts')] };
  const handle = { base, port, root, dbPath, logPath: join(root, 'server.log'), environment, process: process_that_ended } as unknown as ServerHandle;
  await restartServer(handle);
  return handle;
}
const server = stopped ? await startAgain(stopped, saved.base)
  : await startServer({ host: 'test_host', databaseName: 'chat-html-trial.db', fakeNow: now, ...(name && { environment: name }) });
const stop = () => void stopServer(server).then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const answer = await fetch(server.base + path, { method, ...(method === 'POST' && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }) });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${path} -> ${answer.status}: ${text}`);
  return JSON.parse(text);
}
function cli(args: string[], stdin?: string): any {
  const done = spawnSync(process.execPath, [join(REPO_ROOT, 'server/cli/main.ts'), ...args, '--json'], {
    cwd: REPO_ROOT, env: { ...server.environment, PLAN_SERVER_URL: server.base }, input: stdin, encoding: 'utf8',
  });
  if (done.status !== 0) throw new Error(done.stderr);
  return JSON.parse(done.stdout);
}

const open: { id: string; ticket: string; title: string; heard: number }[] = [];
try {
  // The newest Worker stands first, so the first chat comes last.
  if (saved) open.push(...saved.chats.map((chat: (typeof open)[number]) => ({ ...chat, heard: 0 })).reverse());
  else for (const [at, chat] of [...chats.entries()].reverse()) {
    const id = `trial-${at + 1}`;
    const ticket: string = cli(['ticket', 'create', '--input-json', '-'], JSON.stringify({ worker_type: 'coding', title: chat.title, brief: 'An invented chat.', manager: { kind: 'chief', id: 'chief' } })).id;
    cli(['ticket', 'approve', ticket, '--ceiling', 'none']);
    const folder = join(server.root, 'files/tickets', ticket, 'artifacts');
    mkdirSync(folder, { recursive: true });
    for (const [name, html] of Object.entries(chat.files ?? {})) writeFileSync(join(folder, name), html);
    await call('POST', `/api/test/signals/${id}/start`);
    await call('POST', '/api/test/connected/bind', { kind: 'ticket', id: ticket, conversation_id: id });
    await call('POST', `/api/test/signals/${id}/finish`);
    for (const line of chat.lines(ticket)) {
      if (line.from === 'user') {
        await call('POST', `/api/tickets/${ticket}/conversation/send`, { conversation_id: id, sender_label: 'owner', mode: 'steer', content: [{ piece: 'text', text: line.text }] });
        await call('POST', `/api/test/signals/${id}/finish`, { only_if_running: true });
      } else await call('POST', `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: chat.title, text: line.text });
    }
    open.push({ id, ticket, title: chat.title, heard: (await call('GET', `/api/test/signals/${id}/delivered`)).texts.length });
  }
} catch (error) {
  await stopServer(server);
  throw error;
}
writeFileSync(process.env.CHAT_HTML_HOME_FILE ?? join(server.root, 'home.json'), JSON.stringify({ base: server.base, chats: open.reverse() }));
console.log(`READY ${server.base}`);
for (const { ticket, title } of open) console.log(`${title}: ${server.base}/#/workspace/${ticket}`);

for (;;) {
  await new Promise((done) => setTimeout(done, 1000));
  for (const chat of open) {
    const { texts } = await call('GET', `/api/test/signals/${chat.id}/delivered`);
    if (texts.length === chat.heard) continue;
    chat.heard = texts.length;
    await call('POST', `/api/test/signals/${chat.id}/message`, { kind: 'ticket', id: chat.ticket, label: chat.title, text: 'Thank you. I have your answer, and I continue with it.' });
    await call('POST', `/api/test/signals/${chat.id}/finish`, { only_if_running: true });
  }
}
