import { ExecutorValidationError } from '../protocol_errors.ts';
import type { HomeEntry } from '../wire.generated.ts';

export type HomeFile = HomeEntry & { sha256: string; byte_count: number };
export function home_files(entries: readonly HomeEntry[]): HomeFile[] {
  return entries.filter((entry): entry is HomeFile => entry.kind === 'file');
}
/** Each folder above `path`, the nearest first. */
export function folders_above(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(1).map((_, index) => parts.slice(0, parts.length - 1 - index).join('/'));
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
    if (kinds.has(path)) refuse(path, 'is there twice');
    if (kind === 'file' && (!/^[0-9a-f]{64}$/.test(sha256 ?? '') || !((byte_count ?? -1) >= 0)))
      refuse(path, 'has no version');
    if (kind === 'link' && !target) refuse(path, 'has no target');
    kinds.set(path, kind);
  }
  for (const path of kinds.keys())
    for (const above of folders_above(path))
      if ((kinds.get(above) ?? 'folder') !== 'folder') refuse(path, 'is below a file or a link');
}
