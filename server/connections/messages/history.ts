import BetterSqlite3 from 'better-sqlite3';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { seal_with, unseal_with } from '../vault.ts';

export interface Contact {
  chat: string;
  recipient?: string;
  name?: string;
  display?: string;
  group?: boolean;
  self?: boolean;
  unread?: number;
  contactOnly?: boolean;
}
export interface Entry {
  chat: string;
  message: string;
  original: string;
  at: number;
  fromMe: boolean;
  sender?: string;
  attachment?: string;
  raw?: string;
  participantPhone?: string;
}
export interface Batch {
  delta?: boolean;
  aliases?: [string, string][];
  contacts?: Contact[];
  messages?: Entry[];
}
const hash = (id: string) => createHash('sha256').update(id).digest('hex');
const folder = (directory: string, id: string) => join(directory, 'history', hash(id));
const page = 50;
// Each link has a private store. The key stays with the device keys in the vault.
export class History {
  private db: BetterSqlite3.Database;
  private key: Buffer;
  private peers = new Map<string, Contact>();
  private directory: string;
  readonly source: string;
  constructor(directory: string, id: string, key: string) {
    this.source = hash(id);
    this.key = Buffer.from(key, 'base64');
    this.directory = folder(directory, id);
    mkdirSync(this.directory, { mode: 0o700, recursive: true });
    const db = (this.db = new BetterSqlite3(join(this.directory, 'history.sqlite')));
    db.pragma('journal_mode=WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS device(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages(chat TEXT, id TEXT, stamp INTEGER,body TEXT NOT NULL, PRIMARY KEY(chat,id));
  CREATE INDEX IF NOT EXISTS by_chat ON messages(chat,stamp DESC);
  CREATE INDEX IF NOT EXISTS recent ON messages(stamp DESC);
  CREATE TABLE IF NOT EXISTS arrival(singleton INTEGER PRIMARY KEY, last INTEGER NOT NULL);
  INSERT OR IGNORE INTO arrival SELECT 1,COALESCE(MAX(rowid),0) FROM messages;
  CREATE TRIGGER IF NOT EXISTS record_arrival AFTER INSERT ON messages BEGIN
    UPDATE arrival SET last=NEW.rowid;
  END;
  CREATE TABLE IF NOT EXISTS downloads(file TEXT PRIMARY KEY);`);
    for (const row of db.prepare('SELECT body FROM chats').iterate()) {
      const item = this.decode<Contact>(row);
      this.peers.set(item.chat, item);
    }
  }
  remember(keys: string) {
    this.db.prepare('INSERT OR REPLACE INTO device VALUES(1,?)').run(this.encode(keys));
  }
  restore() {
    const row = this.db.prepare('SELECT body FROM device WHERE id=1').get();
    return row ? this.decode<string>(row) : null;
  }
  oldest(chat: string) {
    const row = this.db
      .prepare('SELECT body FROM messages WHERE chat=? ORDER BY stamp,rowid LIMIT 1')
      .get(hash(chat));
    return row ? this.decode<Entry>(row) : undefined;
  }
  private decode<T>(row: unknown): T {
    return JSON.parse(unseal_with(this.key, (row as { body: string }).body)!);
  }
  private encode(item: unknown) {
    return seal_with(this.key, JSON.stringify(item));
  }
  save(batch: Batch) {
    if (!this.db.open) return;
    const peer = this.db.prepare('INSERT OR REPLACE INTO chats VALUES(?,?)');
    const save = this.db.prepare(
      'INSERT INTO messages(rowid,chat,id,stamp,body) VALUES((SELECT last+1 FROM arrival),?,?,?,?) ON CONFLICT(chat,id) DO UPDATE SET stamp=excluded.stamp,body=excluded.body',
    );
    this.db.transaction(() => {
      const update = (item: Contact) => {
        const previous = this.peers.get(item.chat);
        const next = {
          ...previous,
          ...Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)),
          chat: item.chat,
        };
        if (previous && !previous.contactOnly) next.contactOnly = false;
        if (!next.name && next.display) next.name = next.display;
        if (batch.delta && item.unread !== undefined && item.unread > 0)
          next.unread = Math.max(previous?.unread ?? 0, 0) + item.unread;
        if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
        this.peers.set(next.chat, next);
        peer.run(hash(next.chat), this.encode(next));
      };
      for (const [old, chat] of batch.aliases ?? []) {
        const previous = this.peers.get(old);
        if (!previous || old === chat) continue;
        update({ ...previous, ...this.peers.get(chat), chat });
        const rows = this.db.prepare('SELECT body FROM messages WHERE chat=?').all(hash(old));
        for (const row of rows) {
          const item = { ...this.decode<Entry>(row), chat };
          save.run(hash(chat), hash(item.message), item.at, this.encode(item));
        }
        this.clear(old);
      }
      for (const item of batch.contacts ?? []) update(item);
      for (const item of batch.messages ?? []) {
        if (this.peers.get(item.chat)?.contactOnly !== false)
          update({ chat: item.chat, contactOnly: false });
        save.run(hash(item.chat), hash(item.message), item.at, this.encode(item));
      }
    })();
  }
  clear(chat: string, message?: string) {
    if (!this.db.open) return;
    if (message)
      this.db.prepare('DELETE FROM messages WHERE chat=? AND id=?').run(hash(chat), hash(message));
    else
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM messages WHERE chat=?').run(hash(chat));
        this.db.prepare('DELETE FROM chats WHERE id=?').run(hash(chat));
        this.peers.delete(chat);
      })();
  }
  contact(chat: string) {
    const row = this.db.prepare('SELECT body FROM chats WHERE id=?').get(hash(chat));
    return row ? this.decode<Contact>(row) : undefined;
  }
  list(query: string, offset: number, contacts: boolean) {
    const order = new Map<string, { stamp: number; count: number; first: number }>();
    for (const row of this.db
      .prepare(
        'SELECT chat,MAX(stamp) AS stamp,MIN(stamp) AS first,COUNT(*) AS count FROM messages GROUP BY chat',
      )
      .iterate() as Iterable<{ chat: string; stamp: number; count: number; first: number }>)
      order.set(row.chat, row);
    const found = this.db
      .prepare('SELECT body FROM chats')
      .all()
      .map((row) => this.decode<Contact>(row))
      .filter(
        (item) =>
          (contacts ? !item.group : !item.contactOnly) &&
          [item.name, item.recipient, item.chat].some((s) => s?.toLowerCase().includes(query)),
      )
      .map((item) => {
        const times = order.get(hash(item.chat));
        return {
          ...item,
          last: times?.stamp ?? 0,
          first: times?.first ?? 0,
          count: times?.count ?? 0,
        };
      })
      .sort(
        (a, b) =>
          Number(!!b.self) - Number(!!a.self) || b.last - a.last || a.chat.localeCompare(b.chat),
      );
    return {
      chats: found.slice(offset, offset + page),
      total: found.length,
      groups: found.filter((chat) => chat.group).length,
      next: found.length > offset + page ? offset + page : null,
    };
  }
  get(chat: string, id: string) {
    const row = this.db
      .prepare('SELECT body FROM messages WHERE chat=? AND id=?')
      .get(hash(chat), hash(id));
    return row ? this.decode<Entry>(row) : undefined;
  }
  read(chat: string | undefined, query: string, offset: number) {
    const matches: Omit<Entry, 'raw' | 'participantPhone'>[] = [];
    const sql =
      'SELECT body FROM messages ' +
      (chat ? 'WHERE chat=? ' : '') +
      'ORDER BY stamp DESC,rowid DESC' +
      (query ? '' : ' LIMIT ? OFFSET ?');
    const rows = this.db
      .prepare(sql)
      .iterate(...(chat ? [hash(chat)] : []), ...(query ? [] : [page + 1, offset]));
    let skip = query ? offset : 0;
    for (const row of rows) {
      const { raw, participantPhone, ...item } = this.decode<Entry>(row);
      if (
        query &&
        ![item.original, item.sender, item.attachment].some((text) =>
          text?.toLowerCase().includes(query),
        )
      )
        continue;
      if (skip) {
        skip--;
        continue;
      }
      if (matches.length === page) return { messages: matches, next: offset + page };
      matches.push(item);
    }
    return { messages: matches, next: null };
  }
  // The next insert must not reuse a deleted message's position.
  position() {
    return (this.db.prepare('SELECT last FROM arrival').get() as { last: number }).last;
  }
  *arrivals(after: number, before: number, descending: boolean) {
    // Close the SQLite read before an asynchronous phone lookup lets an import write.
    const select = this.db.prepare(
      'SELECT rowid,body FROM messages WHERE rowid>? AND rowid<? ORDER BY rowid ' +
        (descending ? 'DESC' : 'ASC') +
        ' LIMIT ?',
    );
    while (true) {
      const rows = select.all(after, before, page) as { rowid: number; body: string }[];
      for (const row of rows) {
        if (descending) before = row.rowid;
        else after = row.rowid;
        yield { position: row.rowid, item: this.decode<Entry>(row) };
      }
      if (rows.length < page) return;
    }
  }
  downloaded(file: string) {
    if (!this.db.open) return false;
    this.db.prepare('INSERT OR IGNORE INTO downloads VALUES(?)').run(file);
    return true;
  }
  close(remove: boolean, forget: (file: string) => void) {
    if (!this.db.open) return;
    if (remove)
      for (const { file } of this.db.prepare('SELECT file FROM downloads').all() as {
        file: string;
      }[])
        forget(file);
    this.db.close();
    this.peers.clear();
    if (remove) rmSync(this.directory, { recursive: true, force: true });
  }
}
