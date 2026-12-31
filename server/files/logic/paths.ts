import { dirname, join, relative, isAbsolute } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { existsSync, lstatSync, realpathSync, readlinkSync, statSync } from 'node:fs';
import type { OwnerKind } from '../contracts.ts';
import { WORKTREE_DIRECTORY } from './ticket_folder.ts';
export const PRIVATE_TICKET_NAMES = new Set([
  WORKTREE_DIRECTORY,
  '.panels-workspace.json',
  '.panels-workspace.json.tmp',
]);
export function is_private_ticket_name(name: string): boolean {
  return (
    PRIVATE_TICKET_NAMES.has(name) || /^\.panels-workspace\.json\.[0-9a-f]{32}\.tmp$/.test(name)
  );
}
/** A checkout is as private as `worktree`. The further repositories of a Ticket have one each. */
export function is_private_ticket_entry(ticket_folder: string, name: string): boolean {
  return is_private_ticket_name(name) || existsSync(join(ticket_folder, name, '.git'));
}
export function private_ticket_path(ownerRoot: string, path: string): boolean {
  if (is_private_ticket_entry(ownerRoot, path.split('/')[0]!)) return true;
  function resolve_alias(target: string, base = '/', depth = 0): string {
    if (depth > 40) throw new Error('Too many symbolic links');
    try {
      return realpathSync.native(isAbsolute(target) ? target : `${base}/${target}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    let cursor = isAbsolute(target) ? '/' : base;
    // Process each symlink before the following '..', because lexical normalization loses that
    // order.
    for (const part of target.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        cursor = dirname(cursor);
        continue;
      }
      const candidate = join(cursor, part);
      try {
        cursor = lstatSync(candidate).isSymbolicLink()
          ? resolve_alias(readlinkSync(candidate), cursor, depth + 1)
          : candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        cursor = candidate;
      }
    }
    return cursor;
  }
  try {
    const owner = resolve_alias(ownerRoot),
      target = resolve_alias(join(ownerRoot, path));
    return (
      path_is_within(owner, target) &&
      is_private_ticket_entry(owner, relative(owner, target).split('/')[0]!)
    );
  } catch {
    return true;
  }
}
export const unsafeEncoded = /%(?:25|2e|2f|5c)/i;
export function safeId(value: string): void {
  if (!value || /[^A-Za-z0-9_-]/.test(value)) throw new Error('unsafe owner id');
}
export function safeRelative(value: string): void {
  if (
    !value ||
    value.startsWith('/') ||
    value.includes('\\') ||
    unsafeEncoded.test(value) ||
    value.split('/').some((p) => !p || p === '.' || p === '..')
  )
    throw new Error('unsafe managed file path');
}
export function inside(root: string, target: string): void {
  if (!path_is_within(root, target)) throw new Error('managed file escapes managed root');
}
/** The file at `path` in `folder`, or null when it is missing or its real place is outside. */
export function file_inside(folder: string, path: string): string | null {
  const file = join(folder, path);
  try {
    return path_is_within(realpathSync.native(folder), realpathSync.native(file)) ? file : null;
  } catch {
    return null;
  }
}
export function symlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
export function server_files_folder(data_folder: string): string {
  return join(data_folder, 'files');
}
export function served_files_root(data_folder: string, kind: OwnerKind): string {
  return join(server_files_folder(data_folder), { ticket: 'tickets', manager: 'managers' }[kind]);
}
export function filesRoot(db: string, kind: OwnerKind): string {
  return served_files_root(dirname(db), kind);
}
export function chief_home_folder(data_folder: string): string {
  return join(server_files_folder(data_folder), 'chief');
}
/** The home of an agent that moved to this machine is built or put aside in these folders. */
const PRIVATE_HOME_NAMES = ['.arriving-files', 'earlier-files'];
const PRIVATE_CHIEF_NAMES = new Set(['.claude', 'tmp', ...PRIVATE_HOME_NAMES]);
export function is_private_chief_name(name: string): boolean {
  return PRIVATE_CHIEF_NAMES.has(name);
}
export function is_private_manager_name(name: string): boolean {
  return PRIVATE_HOME_NAMES.includes(name);
}
export function resolveChiefFile(db: string, path: string): string {
  safeRelative(path);
  const rootPath = chief_home_folder(dirname(db));
  if (symlink(rootPath)) throw new Error('managed file root is a symlink');
  const root = realpathSync.native(rootPath);
  const target = realpathSync.native(join(root, path));
  inside(root, target);
  // The requested name and the real name both count, so no link opens a private folder.
  for (const name of [path, relative(root, target)])
    if (is_private_chief_name(name.split('/')[0]!)) throw new Error('private folder for The Boss');
  if (!statSync(target).isFile()) throw new Error('managed file is not a regular file');
  return target;
}
/** `folder` keeps the real file inside one folder of its owner, so no link leads out of it. */
export function resolveFile(
  db: string,
  kind: OwnerKind,
  owner: string,
  path: string,
  folder = '',
): string {
  safeId(owner);
  safeRelative(path);
  const rootPath = filesRoot(db, kind);
  if (kind === 'ticket' && private_ticket_path(join(rootPath, owner), path))
    throw new Error('private Ticket workspace');
  if (symlink(rootPath)) throw new Error('managed file root is a symlink');
  const root = realpathSync(rootPath);
  const ownerPath = join(root, owner);
  if (symlink(ownerPath)) throw new Error('managed entity directory is a symlink');
  const ownerRoot = realpathSync(ownerPath);
  const target = realpathSync(join(ownerRoot, path));
  inside(root, ownerRoot);
  inside(join(ownerRoot, folder), target);
  if (kind === 'manager')
    for (const name of [path, relative(ownerRoot, target)])
      if (PRIVATE_HOME_NAMES.includes(name.split('/')[0]!)) throw new Error('private home folder');
  if (!statSync(target).isFile()) throw new Error('managed file is not a regular file');
  return target;
}
