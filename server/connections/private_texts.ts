import type { Database, ReadSql } from '../core/database/contracts.ts';
import { Vault } from './vault.ts';

/**
 * The secrets that the home keeps for agents. No list shows one. Only `server/agent_sign_ins/` reads
 * them, and it gives a sign-in only to a machine that the home marked.
 */
export type PrivateTextName =
  'chatgpt_sign_in' | `chatgpt_sign_in:${string}` | `agent_key:${string}`;

export class PrivateTexts {
  private readonly database: Database;
  private readonly now: () => number;
  private readonly vault: Vault;
  constructor(database: Database, database_path: string, now: () => number) {
    this.database = database;
    this.now = now;
    this.vault = new Vault(database, database_path, now);
  }
  save(name: PrivateTextName, text: string): void {
    this.database.write((tx) =>
      tx.run(
        `INSERT INTO connection_private_texts(name,sealed,updated_at) VALUES(?,?,?)
          ON CONFLICT(name) DO UPDATE SET sealed=excluded.sealed,updated_at=excluded.updated_at`,
        [name, this.vault.seal(tx, text), this.now()],
      ),
    );
  }
  /** Null if nothing has this name, or if the key of Connections was lost. Inside a read or a write, give its `sql`. */
  open(name: PrivateTextName, sql?: ReadSql): string | null {
    const read = (from: ReadSql) =>
      from.get<{ sealed: string }>('SELECT sealed FROM connection_private_texts WHERE name=?', [
        name,
      ]);
    const saved = sql === undefined ? this.database.read(read) : read(sql);
    return saved === undefined ? null : this.vault.unseal(saved.sealed);
  }
  remove(name: PrivateTextName): void {
    this.database.write((tx) =>
      tx.run('DELETE FROM connection_private_texts WHERE name=?', [name]),
    );
  }
}
