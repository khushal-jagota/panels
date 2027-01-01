// Check the signed helpers on a disposable hosted Mac without asking for access.
import assert from 'node:assert/strict';
import { execFile, type SpawnOptions } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import BetterSqlite3 from 'better-sqlite3';
import type { OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { build_messages_helper, helperId, helperName } from '../build.ts';
import { call_helper } from '../machine.ts';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const execute = promisify(execFile);
const run = async ([cmd, ...args]: string[]) => execute(cmd!, args, { timeout: 300000 });
/** An invented Messages database. The people and their words do not exist. */
async function invented_messages(home: string) {
  const folder = join(home, 'Library/Messages');
  await mkdir(folder, { recursive: true });
  const db = new BetterSqlite3(join(folder, 'chat.db'));
  db.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT NOT NULL, service TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE NOT NULL, style INTEGER, chat_identifier TEXT, service_name TEXT, display_name TEXT);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE NOT NULL, text TEXT, handle_id INTEGER, date INTEGER, is_from_me INTEGER DEFAULT 0);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);`);
  const date = (Date.now() / 1000 - 978307200 - 60) * 1e9;
  for (const [index, chat] of chats.entries()) {
    const id = index + 1;
    db.prepare('INSERT INTO handle VALUES (?, ?, ?)').run(id, chat, 'iMessage');
    db.prepare('INSERT INTO chat VALUES (?, ?, 45, ?, ?, NULL)').run(
      id,
      `any;-;${chat}`,
      chat,
      'iMessage',
    );
    db.prepare('INSERT INTO chat_handle_join VALUES (?, ?)').run(id, id);
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?, 0)').run(
      id,
      `m${id}`,
      `Hello from ${chat}`,
      id,
      date,
    );
    db.prepare('INSERT INTO chat_message_join VALUES (?, ?, ?)').run(id, id, date);
  }
  db.close();
}
// A space in an ID once stopped the reading, and a plus must stay a plus.
const chats = ['mira holt@example.com', '+15550100042'];
const root = await mkdtemp(join(tmpdir(), 'messages-proof-'));
const trial = await mkdtemp(join(root, 'messages-trial-'));
const children = new OneShotChildren();
try {
  const test = join(root, 'outbox');
  const home = await mkdtemp(join(root, 'invented-'));
  await run([
    '/usr/bin/clang',
    fileURLToPath(new URL('./outbox.c', import.meta.url)),
    '-lsqlite3',
    '-o',
    test,
  ]);
  await run([test, home, 'prepare']);
  await run([test, home, 'cleanup']);
  console.log('The attachment check passed across two processes.');
  const normal = await build_messages_helper(root, '-', run);
  const marker = join(root, 'other-installation');
  await writeFile(marker, 'untouched', { flag: 'wx' });
  const isolated = await build_messages_helper(trial, '-', run, true);
  // The target has to run for a non-interactive Automation check.
  await run(['/usr/bin/open', '-gj', '-a', 'Messages']);
  await run([
    '/usr/bin/osacompile',
    '-o',
    join(root, 'send.scpt'),
    join(normal, 'Contents/Resources/send.applescript'),
  ]);
  const permissions = [];
  for (const [app, id, name] of [
    [normal, helperId, helperName],
    [isolated, helperId + '.trial', 'Messages Trial Helper'],
  ] as const) {
    assert.equal(app, join(app === normal ? root : trial, name + '.app'));
    await run(['/usr/bin/codesign', '--verify', '--strict', '-R', '=identifier "' + id + '"', app]);
    const { body } = await call_helper(app, children, { action: 'preflight' }, Buffer.alloc(0));
    assert.equal(body.result?.name, name);
    console.log(id, body.result);
    permissions.push(body.result);
    // The home compares this identifier with the one that had the rights before.
    const status = await call_helper(app, children, { action: 'status' }, Buffer.alloc(0));
    assert.equal(status.body.program, id);
    assert.equal(status.body.sending, body.result?.automation);
    console.log(id, status.body.access, 'sending:', status.body.sending);
  }
  await invented_messages(home);
  const at_home = {
    signal: children.signal,
    spawn: (command: string, args: readonly string[], options: SpawnOptions) =>
      children.spawn(command, ['--env', `CFFIXED_USER_HOME=${home}`, ...args], options),
  } as OwnedOneShotChildren;
  const ask_memory = async (path: string) => {
    const { body, bytes } = await call_helper(
      normal,
      at_home,
      { action: 'memory', path },
      Buffer.alloc(0),
    );
    return { status: body.result?.status, text: bytes?.toString('utf8') ?? '' };
  };
  const threads = await ask_memory('/v1/imessage/threads?limit=10');
  assert.equal(threads.status, 200, threads.text);
  for (const chat of chats) {
    assert.ok(threads.text.includes(chat), threads.text);
    const thread = await ask_memory(`/v1/imessage/thread?thread_id=${encodeURIComponent(chat)}`);
    assert.equal(thread.status, 200, thread.text);
    assert.ok(thread.text.includes(`Hello from ${chat}`), thread.text);
  }
  for (const path of ['/v1/imessage/send', '/v1/contacts/batch'])
    assert.notEqual((await ask_memory(path)).status, 200);
  console.log('The code of GBrain reads the invented messages in our helper, and cannot send.');
  await rm(trial, { recursive: true });
  await assert.rejects(lstat(trial), { code: 'ENOENT' });
  assert.equal(await readFile(marker, 'utf8'), 'untouched');
  await run(['/usr/bin/codesign', '--verify', '--strict', normal]);
  console.log('The trial folder is gone. The separate app still verifies.');
  // Gather both results and verify cleanup even if a runner has prior access.
  for (const result of permissions) {
    // A hosted Mac can already open the empty database. A missing database proves nothing.
    assert.ok(result.disk === 'allowed' || result.disk === 'not allowed yet');
    assert.equal(result.contacts, 'not allowed yet');
    assert.equal(result.automation, 'not allowed yet');
  }
} finally {
  children.seal();
  await children.settled();
  await rm(root, { recursive: true, force: true });
}
