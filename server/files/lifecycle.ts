import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../core/database/contracts.ts';
import { deleted_managers_without_process } from '../executor/data/agent_revocation.ts';
import { current_manager_id } from '../managers/id_replacements.ts';
import { moving_homes_folder } from '../executor/moving_homes.ts';
import { filesRoot, symlink } from './logic/paths.ts';
export interface QuarantinedFiles {
  original: string;
  quarantine: string;
}
const quarantine_folder = (root: string) => join(dirname(root), '.manager-quarantine');
export function quarantine_manager_files(db: string, owner: string): QuarantinedFiles | null {
  if (!db) throw new Error('managed file lifecycle needs a file-backed database');
  const root = filesRoot(db, 'manager');
  if (symlink(root)) throw new Error('managed Manager file root is a symlink');
  const original = join(root, owner);
  if (!existsSync(original) && !symlink(original)) return null;
  const quarantines = quarantine_folder(root);
  mkdirSync(quarantines, { recursive: true });
  const target = join(quarantines, owner + '.' + randomUUID().replaceAll('-', ''));
  renameSync(original, target);
  return { original, quarantine: target };
}
export function restore_quarantined_files(files: QuarantinedFiles | null): void {
  if (files) renameSync(files.quarantine, files.original);
}
export function purge_quarantined_files(files: QuarantinedFiles | null): void {
  if (!files) return;
  try {
    const info = lstatSync(files.quarantine);
    rmSync(files.quarantine, {
      recursive: info.isDirectory() && !info.isSymbolicLink(),
      force: true,
    });
  } catch (error) {
    /* Canonical deletion already committed. The quarantined path is unreachable. */
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('quarantined file purge failed', files.quarantine, error);
  }
}

/**
 * At startup, finish a delete that a crash cut short. The Manager row says how it ended: the files
 * of a Manager that remains go back, and those of a deleted one go. Files never go back over a
 * folder that is there.
 */
export function settle_quarantined_manager_files(sql: ReadSql, db: string): void {
  const root = filesRoot(db, 'manager');
  const quarantines = quarantine_folder(root);
  if (!existsSync(quarantines) || symlink(quarantines) || symlink(root)) return;
  for (const name of readdirSync(quarantines)) {
    const saved_id = /^(.+)\.[0-9a-f]{32}$/.exec(name)?.[1];
    if (saved_id === undefined) continue;
    const owner = current_manager_id(sql, saved_id);
    const files = { original: join(root, owner), quarantine: join(quarantines, name) };
    if (!sql.get('SELECT 1 FROM managers WHERE id=?', [owner])) purge_quarantined_files(files);
    else if (existsSync(files.original) || symlink(files.original))
      console.warn('Kept quarantined Manager files, because the Manager has a folder', name);
    else
      try {
        mkdirSync(root, { recursive: true });
        restore_quarantined_files(files);
      } catch (error) {
        console.error('Could not put the files of a Manager back', name, error);
      }
  }
}

export function remove_moving_home(db: string, id: string): void {
  try {
    rmSync(join(moving_homes_folder(dirname(db)), id), { recursive: true, force: true });
  } catch (error) {
    console.warn('Could not remove the moving home of a deleted Manager', id, error);
  }
}
/**
 * A Manager process that outlived its delete can write its folder again. The folder goes when that
 * process is gone. Only a deleted Manager that left a process behind is named here.
 */
export function remove_folders_of_deleted_managers(sql: ReadSql, db: string): void {
  for (const id of deleted_managers_without_process(sql))
    try {
      purge_quarantined_files(quarantine_manager_files(db, id));
      remove_moving_home(db, id);
    } catch (error) {
      console.error('Could not remove the folder of a deleted Manager', id, error);
    }
}
