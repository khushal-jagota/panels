import type { Config } from '../../core/config.ts';
import type { Database } from '../../core/database/contracts.ts';
import { Vault } from '../vault.ts';
import * as actions from './actions.ts';
import { is_home_key, type HomeKeyName } from './logic/home_keys.ts';
import type {
  CredentialMetadata,
  CredentialReference,
  CredentialResolver,
  CredentialSecret,
  CredentialWrite,
  ResolvedCredential,
} from './contracts.ts';
import * as data from './data.ts';
import { invalid } from './logic/validation.ts';
import { secret_values } from './logic/values.ts';
import { move_old_values, remove_old_key_files } from './old_store.ts';

export { MAX_NAME_LENGTH } from './configuration.ts';
export type {
  CredentialMetadata,
  CredentialReference,
  CredentialResolver,
  CredentialSecret,
} from './contracts.ts';
export type { CredentialRequestOperations } from './requests/service.ts';
export type { HomeKeyName };
export { secret_values };

type Settings = Pick<Config, 'db_path' | 'old_credential_key_path' | 'backup_dir'>;

/** The saved keys of this home. The home makes it one time, and each part that needs a key gets it. */
export class SavedKeys implements CredentialResolver {
  private readonly database: Database;
  private readonly settings: Settings;
  private readonly now: () => number;
  readonly vault: Vault;
  private readonly old_files = new Set<string>();
  constructor(database: Database, settings: Settings, now: () => number) {
    this.database = database;
    this.settings = settings;
    this.now = now;
    this.vault = new Vault(database, settings.db_path, now);
  }

  /** Null if no key has this name, or if it needs its value again. */
  get(name: string): CredentialSecret | null {
    return this.database.read((sql) => {
      const saved = data.find_metadata(sql, { scheme: 'local', name });
      return saved && data.read_secret(sql, saved, this.vault);
    });
  }
  /** Like `get`, but says in words why there is no value. */
  resolve(reference: CredentialReference): ResolvedCredential {
    if (is_home_key(reference.name))
      throw invalid(`Only the home can use the saved key "${reference.name}".`);
    return this.database.read((sql) => {
      const metadata = data.find_metadata(sql, reference);
      if (!metadata)
        throw invalid(`No credential is named "${reference.name}". Ask the owner to save it.`);
      const secret = data.read_secret(sql, metadata, this.vault);
      if (!secret)
        throw invalid(
          `The saved key "${reference.name}" needs its value again. Ask for it with panels credential request and the same name.`,
        );
      return { metadata, secret };
    });
  }
  list(limit: number, offset: number): ReturnType<typeof data.list_metadata> {
    return this.database.read((sql) => data.list_metadata(sql, limit, offset, this.vault));
  }
  save(write: CredentialWrite): CredentialMetadata {
    return this.database.write((tx) => actions.create_credential(tx, write, this.options()));
  }
  /** The home finds its own key by name, saves it in place of an old one, or removes it with null. */
  set(name: HomeKeyName, secret: CredentialSecret | null): void {
    this.database.write((tx) => {
      const reference = { scheme: 'local', name } as const;
      const saved = data.find_metadata(tx, reference);
      if (saved) actions.delete_credential(tx, saved.id);
      if (secret)
        actions.create_credential(
          tx,
          { reference, auth_kind: secret.kind, secret },
          this.options(),
        );
    });
  }
  /** For words that can hold a key and must last over a restart. */
  seal(text: string): string {
    return this.database.write((tx) => this.vault.seal(tx, text));
  }
  /** Null when the key of the vault is another one now. */
  unseal(sealed: string): string | null {
    return this.vault.unseal(sealed);
  }
  replace_value(
    id: string,
    value: { name: string; value: string },
    expected_revision: number,
  ): CredentialMetadata {
    return this.database.write((tx) =>
      actions.replace_value(tx, id, value, expected_revision, this.options()),
    );
  }
  rename(id: string, name: string, expected_revision: number): CredentialMetadata {
    return this.database.write((tx) =>
      actions.rename_credential(tx, id, name, expected_revision, this.now()),
    );
  }
  remove(id: string): void {
    this.database.write((tx) => actions.delete_credential(tx, id));
  }

  /**
   * Takes over the value of an old setting, one time. A key that the User removes later does not
   * come back at the next start, and a key that already has this name stays. If the old value was in
   * a file, the file goes when no backup needs it.
   */
  move_in(name: string, token: string, old_file: string): void {
    this.old_files.add(old_file);
    if (this.database.read((sql) => data.has_moved_in(sql, name))) return;
    this.database.write((tx) => {
      const reference = { scheme: 'local', name } as const;
      if (!data.find_metadata(tx, reference))
        actions.create_credential(
          tx,
          { reference, auth_kind: 'bearer', secret: { kind: 'bearer', token } },
          this.options(),
        );
      data.mark_moved_in(tx, name);
    });
  }
  /** After an update, the first start seals the values of the old key store. */
  move_old_values(): void {
    move_old_values(this.database, this.settings.old_credential_key_path, this.options());
  }
  remove_old_key_files(): void {
    remove_old_key_files(this.database, this.settings, [...this.old_files]);
  }
  private options(): actions.CredentialWriteOptions {
    return { now: this.now(), vault: this.vault };
  }
}
