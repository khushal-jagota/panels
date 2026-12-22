/** A module that a mock of `node:fs/promises` loads, so it must not load that module itself. */
import { existsSync, readdirSync } from 'node:fs';
import type * as FileSystem from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** Below `root()`, a name also finds an entry that differs only in capital letters, as on a Mac. */
export function mac_names(real: typeof FileSystem, root: () => string | null) {
  const found = (path: string): string => {
    const top = root();
    if (top === null || !path.startsWith(`${top}/`)) return path;
    let current = top;
    for (const part of path.slice(top.length + 1).split('/')) {
      const names = existsSync(current) ? readdirSync(current) : [];
      const same = names.find((name) => name.toLowerCase() === part.toLowerCase());
      current = join(current, names.includes(part) ? part : (same ?? part));
    }
    return current;
  };
  const one = <A extends unknown[], R>(work: (path: never, ...rest: A) => R) =>
    ((path: string, ...rest: A) => work(found(path) as never, ...rest)) as typeof work;
  return {
    lstat: one(real.lstat) as typeof real.lstat,
    stat: one(real.stat) as typeof real.stat,
    mkdir: one(real.mkdir) as typeof real.mkdir,
    readdir: one(real.readdir) as typeof real.readdir,
    rm: one(real.rm),
    unlink: one(real.unlink),
    rename: async (from: string, to: string) => {
      const target = found(to);
      await real.rename(found(from), target);
      // The entry gets the name that the caller asked for.
      await real.rename(target, join(dirname(target), basename(to)));
    },
  };
}
