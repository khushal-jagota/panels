import type { Database } from '../core/database/contracts.ts';
import { Vault } from './vault.ts';

/** The secrets that the home itself needs. No list shows them, and no route or agent reads one. */
export type PrivateTextName = 'chatgpt_sign_in';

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
  /** Null if nothing has this name, or if the key of Connections was lost. */
  open(name: PrivateTextName): string | null {
    const saved = this.database.read((sql) =>
      sql.get<{ sealed: string }>('SELECT sealed FROM connection_private_texts WHERE name=?', [
        name,
      ]),
    );
    return saved === undefined ? null : this.vault.unseal(saved.sealed);
  }
  remove(name: PrivateTextName): void {
    this.database.write((tx) =>
      tx.run('DELETE FROM connection_private_texts WHERE name=?', [name]),
    );
  }
}
