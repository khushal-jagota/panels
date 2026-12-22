import { readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { ArtifactEntry } from '../contracts.ts';
/** Missing entries read as empty; any other filesystem failure is logged and read as empty. */
export function absent<T>(path: string, fallback: T): (error: unknown) => T {
  return (error) => {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      console.warn('artifact listing could not read', path, error);
    return fallback;
  };
}
/** The same rule for a direct read. */
export function attempt<T, F>(path: string, fallback: F, read: () => T): T | F {
  try {
    return read();
  } catch (error) {
    return absent(path, fallback)(error);
  }
}
function children(root: string): { name: string; file: boolean; modified: number }[] {
  const names = attempt(root, [] as string[], () => readdirSync(root));
  const result = [];
  for (const name of names.sort()) {
    const info = lstatSync(join(root, name));
    if (!info.isSymbolicLink() && (info.isFile() || info.isDirectory()))
      result.push({ name, file: info.isFile(), modified: info.mtimeMs / 1000 });
  }
  return result;
}
function newest(root: string): number {
  const times = children(root).map((c) => (c.file ? c.modified : newest(join(root, c.name))));
  return Math.max(0, ...times);
}
/** Every entry below one folder. It reads directly, so only the walking thread runs it. */
export function foldDirectory(
  root: string,
  prefix = '',
  excluded_name: (name: string) => boolean = () => false,
): ArtifactEntry[] {
  const info = attempt(root, null, () => lstatSync(root));
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return [];
  const entries: ArtifactEntry[] = [];
  for (const child of children(root)) {
    if (excluded_name(child.name)) continue;
    const path = prefix + child.name,
      disk = join(root, child.name);
    if (child.file)
      entries.push({ name: child.name, opens: path, modified_at: child.modified, children: [] });
    else {
      const page = join(disk, 'index.html');
      const index = attempt(page, null, () => lstatSync(page));
      if (index?.isFile() && !index.isSymbolicLink())
        entries.push({
          name: child.name,
          opens: path + '/index.html',
          modified_at: newest(disk),
          children: [],
        });
      else {
        const nested = foldDirectory(disk, path + '/');
        if (nested.length)
          entries.push({
            name: child.name,
            opens: null,
            modified_at: Math.max(...nested.map((c) => c.modified_at)),
            children: nested,
          });
      }
    }
  }
  entries.sort((a, b) => {
    if (a.modified_at !== b.modified_at) return b.modified_at - a.modified_at;
    const left = a.name.toLowerCase(),
      right = b.name.toLowerCase();
    if (left !== right) return left < right ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return entries;
}
