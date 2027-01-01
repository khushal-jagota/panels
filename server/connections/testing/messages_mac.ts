import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import BetterSqlite3 from 'better-sqlite3';
import WebSocket, { WebSocketServer } from 'ws';
import { MachineRelay } from '../../executor/relay.ts';
import {
  AWAY,
  exchange,
  INSTALL_HELPER,
  REFUSED_FOLDERS,
  type Answer,
  type Macs,
  type Request,
} from '../../executor/imessage/channel.ts';
import type { MacFolder } from '../../shared/connections.ts';
import { answer_messages } from '../../executor/imessage/machine.ts';

// Run the helper's actual reader against invented tables. Only the Mac APIs are stand-ins.
export async function invented_mac() {
  const db = new BetterSqlite3(':memory:');
  db.exec(`CREATE TABLE chat(guid,display_name,chat_identifier,service_name);
    CREATE TABLE handle(id);
    CREATE TABLE chat_handle_join(chat_id,handle_id);
    CREATE TABLE message(guid,text,attributedBody,is_from_me,is_read,date,handle_id,service,cache_has_attachments);
    CREATE TABLE chat_message_join(chat_id,message_id,message_date);
    CREATE TABLE message_attachment_join(message_id,attachment_id);
    CREATE TABLE attachment(filename,transfer_name);
    INSERT INTO chat VALUES ('any;-;1',NULL,'+12025550101','iMessage'),
      ('any;+;2','School','group','SMS'),('any;-;3',NULL,'unknown',NULL);
    INSERT INTO handle VALUES ('+12025550101'),('+12025550102');
    INSERT INTO chat_handle_join VALUES (1,1),(2,1),(2,2);
    INSERT INTO attachment VALUES ('first','1.png'),('second','2.pdf');
    INSERT INTO message_attachment_join VALUES (1,1),(1,2);`);
  const token = crypto.randomUUID();
  for (let i = 1; i <= 53; i++) {
    const date = i * 86400 * 1e9 * 4;
    db.prepare('INSERT INTO message VALUES (?,NULL,?,0,?,?,1,?,?)').run(
      String(i),
      i === 1 ? token : String(i),
      i > 1 ? 1 : 0,
      date,
      'SMS',
      i === 1 ? 1 : 0,
    );
    db.prepare('INSERT INTO chat_message_join VALUES (2,?,?)').run(i, date);
  }
  const main = runInNewContext(
    readFileSync(new URL('../../executor/imessage/messages.js', import.meta.url), 'utf8'),
  );
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const sent: string[] = [];
  let away = false;
  let expire = false;
  const access = { automation: false, disk: false, contacts: false };
  /** The folders that macOS refused to the agents. */
  const folders: MacFolder[] = [];
  let sender = 'mac@example.test';
  /** The helpers that the home sent. A wrong signature is not installed. */
  const helpers: string[] = [];
  /** What the memory asked, in the words of GBrain's helper. */
  const asked: string[] = [];
  server.on('connection', (socket) => {
    new MachineRelay(socket, async (stream) => {
      void answer_messages(stream, async (request, bytes) => {
        if (request.action === INSTALL_HELPER) {
          helpers.push(String(bytes).trim());
          return {
            body:
              helpers.at(-1) === 'signed' && bytes.length === 1_000_000
                ? {}
                : { error: 'The signature is not right.' },
          };
        }
        if (request.action === REFUSED_FOLDERS) return { body: { folders } };
        for (const key of ['automation', 'disk', 'contacts'] as const)
          if (request.action === key) access[key] = true;
        if (['status', 'automation', 'disk', 'contacts'].includes(request.action))
          return {
            body: { access, helper: 'Test helper', account: access.automation ? sender : '' },
          };
        if (request.action === 'memory') {
          asked.push(request.path!);
          const right = request.path!.startsWith('/v1/contacts/') ? 'contacts' : 'disk';
          const [status, data] = access[right] ? [200, { data: [] }] : [403, { code: 'no_access' }];
          return { body: { result: { status } }, bytes: Buffer.from(JSON.stringify(data)) };
        }
        if (
          ['target', 'send'].includes(request.action) &&
          (!access.automation || request.account !== sender)
        )
          return { body: { error: 'Check the sending account.' } };
        if (request.action === 'send' && expire) {
          request.expires = Date.now() - 1;
          expire = false;
        }
        let file: Buffer | undefined;
        const body: Answer = main(
          request,
          (sql: string, args: unknown[]) => {
            if (!access.disk) throw Error();
            return db.prepare(sql).all(...args);
          },
          () => (access.contacts ? [['+1 (202) 555-0101', 'Alex']] : []),
          (path: string) => {
            file = Buffer.from(path);
            return true;
          },
          (_chat: string, route: string) => {
            if (request.filename && !bytes.length) throw Error();
            sent.push(route);
            return { outcome: route === 'RCS' ? 'unknown' : 'sent' };
          },
        );
        return { body, bytes: file };
      });
    });
  });
  const relay = async () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const socket = new WebSocket('ws://127.0.0.1:' + address.port);
    await once(socket, 'open');
    return new MachineRelay(socket);
  };
  const macs: Macs = {
    list: () => [{ machine_id: 'mac', name: 'Mac', is_away: away }],
    async ask(_id: string, request: Request, bytes?: Buffer) {
      if (away) return { body: { error: AWAY } };
      return exchange(await relay(), request, bytes);
    },
  };
  return {
    macs,
    relay,
    helpers,
    sent,
    token,
    db,
    access,
    folders,
    asked,
    switchAccount(value: string) {
      sender = value;
    },
    expireNext() {
      expire = true;
    },
    sleep() {
      away = true;
    },
    wake() {
      away = false;
    },
    close() {
      db.close();
      server.close();
    },
  };
}
