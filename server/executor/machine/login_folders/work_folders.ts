/** Git work folders that an agent made inside its login folder. Their repository is somewhere else. */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { path_is_within } from '../../../core/path_containment.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { remove_anchored } from '../../../ticket_workspaces/filesystem/safety.ts';
import { git } from '../../../ticket_workspaces/filesystem/shared.ts';
import { checkout_only_here } from '../removal/checkout.ts';

export type Git = NonNullable<WorkspaceOptions['git_execution']>;
export interface UnsavedWork {
  readonly path: string;
  readonly reasons: readonly string[];
}
/** The checks of one login folder. Work that is not checked by then stays. */
const CHECK_SECONDS = 120;

async function has_repository_outside(path: string, login_folder: string): Promise<boolean> {
  const git_path = join(path, '.git');
  const target = await realpath(git_path).catch(() => null);
  if (target !== null && (await lstat(target)).isDirectory())
    return !path_is_within(await realpath(login_folder), target);
  const link = await readFile(git_path, 'utf8').catch(() => null);
  // Nobody can say whose work it is.
  if (link === null) return true;
  const repository = /^gitdir: (.+)$/m.exec(link)?.[1];
  return repository !== undefined && !path_is_within(login_folder, resolve(path, repository));
}
/** It enters no link. A clone has a `.git` folder, and programs keep clones of plugins here. */
export async function work_folders(login_folder: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(folder: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '.git') continue;
      const path = join(folder, entry.name);
      const link = await lstat(join(path, '.git')).catch(() => null);
      const points_away = link?.isFile() || link?.isSymbolicLink();
      if (points_away && (await has_repository_outside(path, login_folder))) found.push(path);
      else await visit(path);
    }
  }
  await visit(login_folder);
  return found.sort();
}
export async function delete_all_except(
  kept: readonly string[],
  folder: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if (kept.includes(path)) continue;
    if (kept.some((inside) => path_is_within(path, inside)))
      await delete_all_except(kept, path, signal);
    else await remove_anchored(path, signal, await lstat(path), await lstat(folder));
  }
}
/** Deletes each work folder that has nothing of its own, and returns the others. */
export async function delete_saved_work(
  paths: readonly string[],
  login_folder: string,
  git_execution: Git,
  signal?: AbortSignal,
): Promise<UnsavedWork[]> {
  const limit = AbortSignal.timeout(CHECK_SECONDS * 1000);
  const options = { git_execution, signal: signal ? AbortSignal.any([signal, limit]) : limit };
  const unsaved: UnsavedWork[] = [];
  for (const path of paths) {
    const reasons = await checkout_only_here(path, login_folder, options).catch(() => {
      signal?.throwIfAborted();
      return ['work that nobody could check: the check took too long'];
    });
    if (reasons.length) {
      unsaved.push({ path, reasons });
      continue;
    }
    // Its repository also forgets the folder. If not, the search still finds it there.
    await git(path, ['worktree', 'remove', '--force', '--force', path], {
      git_execution,
      signal,
    }).catch(() => signal?.throwIfAborted());
    const left = await lstat(path).catch(() => null);
    if (left !== null) await remove_anchored(path, signal, left);
  }
  return unsaved;
}
