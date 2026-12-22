/**
 * The homes of Managers and of The Boss that are between two machines. Each file is stored under
 * its digest, outside the served folders, so only the two machines of the move reach it. A home
 * leaves this folder when the new machine has it, or when its move fails.
 */
import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  statfs,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setImmediate as next_turn } from 'node:timers/promises';
import { resolve_path_sync } from '../core/path_resolution.ts';
import { PlannerError } from '../core/contracts.ts';
import { chief_home_folder, served_files_root } from '../files/logic/paths.ts';
import { FileHasher } from './file_hasher.ts';
import { safe_component, with_regular_descriptor } from './files.ts';
import { home_files, require_safe_home } from './logic/home_entries.ts';
import type { HomeFile } from './logic/home_entries.ts';
import { TICKET_FILES_FREE_BYTES } from './machine/configuration.ts';
import { contained_path } from './machine/file_metadata.ts';
import { decode_bounded, ExecutorValidationError } from './protocol.ts';
import type { FileManifest, HomeEntry, HomeList } from './wire.generated.ts';

const ENTRIES_IN_ONE_TURN = 1000;
export function moving_homes_folder(data_folder: string): string {
  return join(data_folder, 'moving-homes');
}
export class MovingHomes {
  private readonly data_folder: string;
  private readonly root: string;
  private readonly hasher = new FileHasher();
  /** The homes that a move collects now. Only their old machines can send. */
  private readonly collected = new Set<string>();
  /** When the last bytes of a home arrived here, on the clock of `performance`. */
  private readonly received_at = new Map<string, number>();

  constructor(db_path: string) {
    this.data_folder = dirname(resolve_path_sync(db_path));
    this.root = moving_homes_folder(this.data_folder);
  }
  begin(owner_id: string): void {
    if (this.collected.has(owner_id))
      throw new PlannerError('validation', 'This home already moves. Wait until that move ends.');
    this.collected.add(owner_id);
  }
  received(owner_id: string): void {
    this.received_at.set(owner_id, performance.now());
  }
  last_received(owner_id: string): number {
    return this.received_at.get(owner_id) ?? 0;
  }
  collected_owners(): string[] {
    return [...this.collected];
  }
  is_collected(owner_id: string): boolean {
    return this.collected.has(owner_id);
  }
  async end(owner_id: string, keep: boolean): Promise<void> {
    try {
      if (!keep) await this.remove(owner_id);
    } finally {
      this.collected.delete(owner_id);
      this.received_at.delete(owner_id);
    }
  }
  async remove(owner_id: string): Promise<void> {
    await rm(this.folder(owner_id), { recursive: true, force: true });
  }
  /** A stop of the server can leave a home that no machine waits for. */
  async remove_all_except(waiting: readonly string[]): Promise<void> {
    const names = await readdir(this.root).catch(() => []);
    for (const name of names)
      if (!waiting.includes(name) && !this.collected.has(name))
        await rm(join(this.root, name), { recursive: true, force: true });
  }
  private folder(owner_id: string): string {
    return join(this.root, safe_component(owner_id));
  }
  file(owner_id: string, sha256: string): string {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ExecutorValidationError('invalid file digest');
    return join(this.folder(owner_id), sha256);
  }
  async entries(owner_id: string, list_sha256: string): Promise<HomeEntry[]> {
    const text = await readFile(this.file(owner_id, list_sha256));
    const entries: HomeEntry[] = [];
    for (let start = 0; start < text.length;) {
      const end = text.indexOf(10, start);
      if (end < 0) throw new ExecutorValidationError('the list of the home is short');
      entries.push(decode_bounded(text.subarray(start, end), 'HomeEntry'));
      start = end + 1;
      if (entries.length % ENTRIES_IN_ONE_TURN === 0) await next_turn();
    }
    require_safe_home(entries);
    return entries;
  }
  /** Each file that is not here yet, once. */
  async missing(owner_id: string, entries: readonly HomeEntry[]): Promise<HomeFile[]> {
    const held = new Map<string, boolean>();
    const missing: HomeFile[] = [];
    for (const file of home_files(entries)) {
      if (held.has(file.sha256)) continue;
      const info = await lstat(this.file(owner_id, file.sha256)).catch(() => null);
      const here = info?.isFile() === true && info.size === file.byte_count;
      held.set(file.sha256, here);
      if (!here) missing.push(file);
    }
    return missing;
  }
  async missing_manifests(owner_id: string, list_sha256: string): Promise<FileManifest[]> {
    const files = await this.missing(owner_id, await this.entries(owner_id, list_sha256));
    return files.map(({ relative_path, sha256, byte_count }) => ({
      scope: 'home',
      owner_id,
      relative_path,
      sha256,
      byte_count,
    }));
  }
  async free_bytes(): Promise<number> {
    const disk = await statfs(this.data_folder);
    return disk.bavail * disk.bsize - TICKET_FILES_FREE_BYTES;
  }
  /**
   * Takes the files that the server already has in its own copy of the home. A server move brought
   * that copy, and a home on the server's own machine is that folder. A second name for a file is
   * not safe, because an agent can still write in the first one.
   */
  async take_served(owner_id: string, entries: readonly HomeEntry[]): Promise<void> {
    const served =
      owner_id === 'chief'
        ? chief_home_folder(this.data_folder)
        : join(served_files_root(this.data_folder, 'manager'), safe_component(owner_id));
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(this.folder(owner_id), { recursive: true, mode: 0o700 });
    for (const file of await this.missing(owner_id, entries)) {
      const part = join(this.folder(owner_id), `.part-${randomUUID()}`);
      try {
        const own = contained_path(served, file.relative_path);
        const info = await lstat(own);
        if (!info.isFile() || info.size !== file.byte_count) continue;
        await copyFile(own, part, constants.COPYFILE_FICLONE);
        const [sha256] = await with_regular_descriptor(part, (copy) => this.hasher.digest(copy.fd));
        if (sha256 === file.sha256) await rename(part, this.file(owner_id, file.sha256));
      } catch {
        // The old machine sends it.
      } finally {
        await rm(part, { force: true });
      }
    }
  }
  /** Files of an earlier pass that changed since then do not stay. */
  async keep_only(owner_id: string, list: HomeList, entries: readonly HomeEntry[]): Promise<void> {
    const wanted = new Set([list.sha256, ...home_files(entries).map(({ sha256 }) => sha256)]);
    for (const name of await readdir(this.folder(owner_id)))
      if (!wanted.has(name)) await rm(join(this.folder(owner_id), name), { force: true });
  }
  stop(): Promise<void> {
    return this.hasher.stop();
  }
}
