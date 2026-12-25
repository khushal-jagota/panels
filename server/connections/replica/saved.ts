/** The copy on the disk of a machine. It is sealed, so that no search through files shows a login. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { new_key, read_key, seal_with, unseal_with } from '../vault.ts';
import type { Replica } from './contracts.ts';

/** Beside it are the store of the connector and the list of what the home does not know yet. */
export const copy_folder = (machine_root: string): string => join(machine_root, 'connections-copy');
export const store_folder = (folder: string): string => folder + '-store';
/** For a machine that the home removed. */
export function delete_copy(machine_root: string): void {
  const folder = copy_folder(machine_root);
  for (const path of [folder, store_folder(folder)]) rmSync(path, { recursive: true, force: true });
}
/** The User decided this: a machine without its home stops to use the logins after it. */
export const COPY_LIVES_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
/** The time of the last contact is the time of the file, so a lease writes it only so often. */
const CONTACT_STEP_MILLISECONDS = 60_000;

export class SavedReplica {
  private readonly folder: string;
  private readonly file: string;
  private readonly now: () => number;
  private known: { replica: Replica; contact_at: number } | null | undefined;
  constructor(folder: string, now: () => number) {
    this.folder = folder;
    this.file = join(folder, 'copy');
    this.now = now;
  }
  exists(): boolean {
    return existsSync(this.folder);
  }
  /** Null without a copy. A copy that is too old is deleted here. */
  read(): Replica | null {
    if (this.known === undefined) this.known = this.load();
    if (this.known && this.now() - this.known.contact_at >= COPY_LIVES_MILLISECONDS) this.remove();
    return this.known?.replica ?? null;
  }
  private load(): { replica: Replica; contact_at: number } | null {
    const key = read_key(join(this.folder, 'key'));
    if (key === null || !existsSync(this.file)) return null;
    const text = unseal_with(key, readFileSync(this.file, 'utf8'));
    return text === null
      ? null
      : { replica: JSON.parse(text) as Replica, contact_at: statSync(this.file).mtimeMs };
  }
  write(replica: Replica): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    chmodSync(this.folder, 0o700);
    const key_file = join(this.folder, 'key');
    let key = read_key(key_file);
    if (key === null) writeFileSync(key_file, (key = new_key()), { mode: 0o600 });
    const next = this.file + '.next';
    writeFileSync(next, seal_with(key, JSON.stringify(replica)), { mode: 0o600, flush: true });
    renameSync(next, this.file);
    this.known = { replica, contact_at: this.now() };
  }
  /** The home accepted a lease. */
  in_contact(): void {
    if (this.read() === null) return;
    const now = this.now();
    if (now - this.known!.contact_at < CONTACT_STEP_MILLISECONDS) return;
    utimesSync(this.file, now / 1000, now / 1000);
    this.known!.contact_at = now;
  }
  until(): number | null {
    return this.read() && this.known!.contact_at + COPY_LIVES_MILLISECONDS;
  }
  remove(): void {
    this.known = null;
    rmSync(this.folder, { recursive: true, force: true });
  }
}
