import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { remove_anchored } from '../../../ticket_workspaces/filesystem/safety.ts';
import { MAX_WORKSPACE_STATE_IDS, type ExecutorPaths } from '../configuration.ts';
import { failure_detail } from '../failure_detail.ts';
import { error_code } from '../file_metadata.ts';
import type { MachineRunningChild } from './contracts.ts';

const QUESTION_INTERVAL_SECONDS = 60;

export interface DeletedManagerFoldersOptions {
  readonly paths: Pick<ExecutorPaths, 'managers' | 'former_manager_root' | 'manager_workspaces'>;
  /**
   * The delete itself removes the folders that the home serves. A cloud computer goes as a whole,
   * after the home asked for code that only it has.
   */
  readonly keeps_folders: () => boolean;
  readonly client: {
    deleted_manager_ids(
      ids: readonly string[],
      signal: AbortSignal,
    ): Promise<readonly string[] | null>;
  };
  readonly children: () => readonly Pick<MachineRunningChild, 'owner'>[];
  readonly warn: (message: string) => void;
}
interface ManagerFolder {
  readonly manager_id: string;
  readonly path: string;
  readonly identity: { readonly dev: number; readonly ino: number };
}

export class DeletedManagerFolders {
  private readonly options: DeletedManagerFoldersOptions;
  private next_question = 0;
  private readonly warned = new Map<string, string>();
  constructor(options: DeletedManagerFoldersOptions) {
    this.options = options;
  }
  private async folders(): Promise<ManagerFolder[]> {
    const { paths } = this.options;
    const found: ManagerFolder[] = [];
    for (const root of [paths.managers, paths.former_manager_root]) {
      if (root === null) continue;
      let names: string[];
      try {
        if (!(await lstat(root)).isDirectory()) continue;
        names = (await readdir(root)).sort();
      } catch (error) {
        if (error_code(error) === 'ENOENT') continue;
        throw error;
      }
      for (const name of names) {
        const path = join(root, name);
        const info = await lstat(path);
        if (info.isDirectory() && /^[A-Za-z0-9_-]{1,64}$/.test(name))
          found.push({
            manager_id: paths.manager_workspaces.owner_for_folder(name),
            path,
            identity: { dev: info.dev, ino: info.ino },
          });
      }
    }
    return found;
  }
  private async deleted(ids: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    const answer = await this.options.client.deleted_manager_ids(ids, signal);
    signal.throwIfAborted();
    return new Set(answer);
  }
  /** It asks again after a folder went, because a last process can write the folder again. */
  async cleanup(signal: AbortSignal): Promise<void> {
    if (this.options.keeps_folders() || performance.now() / 1000 < this.next_question) return;
    this.next_question = performance.now() / 1000 + QUESTION_INTERVAL_SECONDS;
    const folders = await this.folders();
    for (let offset = 0; offset < folders.length; offset += MAX_WORKSPACE_STATE_IDS) {
      const batch = folders.slice(offset, offset + MAX_WORKSPACE_STATE_IDS);
      const deleted = await this.deleted(
        batch.map((folder) => folder.manager_id),
        signal,
      );
      for (const folder of batch)
        if (deleted.has(folder.manager_id)) await this.remove(folder, signal);
    }
  }
  private async remove({ manager_id, path, identity }: ManagerFolder, signal: AbortSignal) {
    try {
      // An earlier removal can take long, so the first answer can be old.
      if (!(await this.deleted([manager_id], signal)).has(manager_id)) return;
      const runs_here = this.options
        .children()
        .some(({ owner }) => owner.kind === 'manager' && owner.id === manager_id);
      if (runs_here || this.options.keeps_folders()) return;
      await remove_anchored(path, signal, identity);
      this.warned.delete(path);
    } catch (error) {
      signal.throwIfAborted();
      const reason = failure_detail(error);
      if (this.warned.get(path) === reason) return;
      this.warned.set(path, reason);
      this.options.warn(`Could not remove the folder of a deleted Manager ${path}: ${reason}`);
    }
  }
}
