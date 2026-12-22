import type { HomeEntry } from '../wire.generated.ts';

export type HomeFile = HomeEntry & { sha256: string; byte_count: number };
export function home_files(entries: readonly HomeEntry[]): HomeFile[] {
  return entries.filter(
    (entry): entry is HomeFile =>
      entry.kind === 'file' && entry.sha256 !== undefined && entry.byte_count !== undefined,
  );
}
