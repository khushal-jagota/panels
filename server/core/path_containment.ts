/** Lexical containment only: symlinks are not checked, so callers must check them. */
import { isAbsolute, relative, sep } from 'node:path';

export function path_is_within(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}
