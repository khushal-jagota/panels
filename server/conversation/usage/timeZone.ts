import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { node_knows_zone } from '../../measures/logic/dates.ts';

const STANDARD_ROOTS = [
  '/usr/share/zoneinfo',
  '/usr/lib/zoneinfo',
  '/usr/share/lib/zoneinfo',
  '/etc/zoneinfo',
];
function roots(): readonly string[] {
  const configured = process.env.PYTHONTZPATH;
  return configured === undefined ? STANDARD_ROOTS : configured.split(delimiter).filter(isAbsolute);
}
function validFile(path: string): boolean {
  if (!statSync(path).isFile()) return false;
  const handle = openSync(path, 'r');
  try {
    const header = Buffer.alloc(4);
    if (readSync(handle, header, 0, header.length, 0) !== 4 || header.toString('ascii') !== 'TZif')
      throw new RangeError('Invalid usage time zone');
    return true;
  } finally {
    closeSync(handle);
  }
}
export function timezone(key: string): string {
  if (node_knows_zone(key)) return key;
  if (
    typeof key !== 'string' ||
    isAbsolute(key) ||
    key.includes('\0') ||
    key.split('/').some((part) => part === '' || part === '.' || part === '..')
  )
    throw new RangeError('Invalid usage time zone');
  const directories = roots();
  let selected: string | undefined;
  for (const root of directories) {
    const path = join(root, key);
    try {
      if (validFile(path)) {
        selected = realpathSync(path);
        break;
      }
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        ['ENOENT', 'ENOTDIR'].includes(String(error.code))
      ))
        throw error;
    }
  }
  if (selected === undefined) throw new RangeError('Invalid usage time zone');
  const candidates = [key];
  for (const root of directories) {
    try {
      const canonical = realpathSync(root);
      if (path_is_within(canonical, selected)) candidates.push(relative(canonical, selected));
    } catch {}
  }
  for (const candidate of candidates) {
    const stripped = candidate.replace(/^(?:(?:right|posix)\/)+/, '');
    const compatible = stripped === 'Factory' ? 'Etc/UTC' : stripped;
    try {
      new Intl.DateTimeFormat('en', { timeZone: compatible }).format();
      return compatible;
    } catch {}
  }
  // Accepted deviation: an installed zone key that Node's ICU cannot name is still admitted and
  // bucketed in UTC instead of failing.
  return 'UTC';
}
