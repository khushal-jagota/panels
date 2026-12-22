import { ExecutorValidationError } from '../protocol_errors.ts';
import { is_arrival_name } from './arrival_names.ts';
import type { HomeEntry } from '../wire.generated.ts';

export type HomeFile = HomeEntry & { sha256: string; byte_count: number };
export function home_files(entries: readonly HomeEntry[]): HomeFile[] {
  return entries.filter((entry): entry is HomeFile => entry.kind === 'file');
}
/**
 * The list comes from another machine. The server and the new machine both call this before they
 * use a path of it, so no entry can lead out of the home.
 */
export function require_safe_home(entries: readonly HomeEntry[]): void {
  const refuse = (path: string, reason: string): never => {
    throw new ExecutorValidationError(
      `The list of the home is not valid. ${JSON.stringify(path)} ${reason}.`,
    );
  };
  const kinds = new Map<string, HomeEntry['kind']>();
  for (const { relative_path: path, kind, sha256, byte_count, target } of entries) {
    if (path.includes('\0') || path.split('/').some((part) => ['', '.', '..'].includes(part)))
      refuse(path, 'is not a path in the home');
    if (is_arrival_name(path.split('/')[0]!))
      refuse(path, 'has a top name that a move uses itself. Rename it, then move again');
    if (kinds.has(path)) refuse(path, 'is there twice');
    if (kind === 'file' && (!/^[0-9a-f]{64}$/.test(sha256 ?? '') || !((byte_count ?? -1) >= 0)))
      refuse(path, 'has no version');
    if (kind === 'link' && !target) refuse(path, 'has no target');
    kinds.set(path, kind);
  }
  // A folder with no entry can be a link with other capital letters, on a disk that ignores them.
  for (const path of kinds.keys())
    if (path.includes('/') && kinds.get(path.slice(0, path.lastIndexOf('/'))) !== 'folder')
      refuse(path, 'is below something that the list does not name as a folder');
}
