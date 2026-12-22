/** Whether a driver runs against an isolated provider home, decided from the machine-owned signal. */
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';

export type ProviderIsolation =
  | { readonly kind: 'isolated'; readonly home: string }
  | { readonly kind: 'normal' }
  | { readonly kind: 'error'; readonly reason: string };

/** The physical path, following symlinks, or null when the path cannot be resolved. */
export function real_path(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Classify a path by its own entry, NOT following a final symlink. `absent` is a missing entry
 * (ENOENT); `symlink` is a link (whether or not its target exists, so a broken link is a `symlink`,
 * never `absent`); `dir` is a real directory; `other` is a file or a resolution error.
 */
export type PathEntry = 'absent' | 'dir' | 'symlink' | 'other';
export function path_entry(path: string): PathEntry {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'other';
  }
  if (stat.isSymbolicLink()) return 'symlink';
  if (stat.isDirectory()) return 'dir';
  return 'other';
}

/**
 * Classify one driver's provider home from the environment.
 *
 * The machine owns the signal. On an isolated install it sets the driver's home variable to the
 * directory `<providers>/<isolated_directory_name>`, where the providers folder is the `providers`
 * sibling of PLAN_EXECUTOR_ROOT in both unit layouts: Linux executor `<root>/data` ->
 * `<root>/providers`; home-bundled `<root>/machine/data` -> `<root>/machine/providers`. Both
 * variables are machine-owned and stripped from the start identity, so a start cannot forge them.
 *
 * The reserved path is anchored to the PHYSICAL installation parent: the directory that holds both
 * `data` and `providers` is resolved through symlinks (so a legitimate alias of the installation
 * collapses), but the providers folder and the provider leaf are NOT followed - a link there would
 * escape the installation. The installer canonicalizes the home through its own `resolved_path`, so
 * the configured value may be the reserved path or its canonical form; both are recognized, and an
 * escaped canonical form is then refused.
 *
 * Results:
 * - `isolated`: the home is the reserved slot, inside a real providers folder, and the slot is a
 *   real directory or truly absent (OpenCode creates it later). `home` is the reserved path.
 * - `error`: the home is the reserved slot but unsafe (providers folder missing or a link, slot is
 *   a link or a resolution error), or the home is inside the providers folder but is not the slot.
 *   The caller must refuse: never fall back to the shared account on this failure.
 * - `normal`: the home variable is unset, or has nothing to do with the providers folder. A normal
 *   or custom account is left untouched.
 */
export function provider_isolation(
  environment: Readonly<NodeJS.ProcessEnv>,
  home_variable: string,
  isolated_directory_name: string,
): ProviderIsolation {
  const executor_root = environment.PLAN_EXECUTOR_ROOT;
  const configured = environment[home_variable];
  if (!executor_root || !configured) return { kind: 'normal' };

  // Anchor to the physical installation parent (the directory that holds data and providers), then
  // take the providers sibling and the leaf WITHOUT following a link on either.
  const parent_lexical = dirname(resolve(executor_root));
  const parent = real_path(parent_lexical) ?? parent_lexical;
  const providers = join(parent, 'providers');
  const expected = join(providers, isolated_directory_name);

  const home = resolve(configured);
  const expected_real = real_path(expected);
  const home_real = real_path(home);

  // Is the machine isolating this driver at the reserved slot? The installer may canonicalize the
  // home, so accept the reserved path itself, its canonical form, or an equal real path.
  const names_reserved =
    home === expected ||
    (expected_real !== null &&
      (home === expected_real || (home_real !== null && home_real === expected_real)));

  if (names_reserved) {
    if (path_entry(providers) !== 'dir')
      return {
        kind: 'error',
        reason: `providers folder is missing or not a real directory: ${providers}`,
      };
    const slot = path_entry(expected);
    if (slot === 'symlink')
      return {
        kind: 'error',
        reason: `reserved provider directory is a link, not a directory: ${expected}`,
      };
    if (slot === 'other')
      return {
        kind: 'error',
        reason: `reserved provider directory could not be resolved: ${expected}`,
      };
    // 'dir' or 'absent': the exact reserved path inside a real providers folder.
    return { kind: 'isolated', home: expected };
  }

  // Not the reserved slot. A home that still sits inside the machine providers folder is not an
  // ordinary external config; refuse rather than guess. Anything else is a normal/custom account.
  if (
    path_is_within(providers, home) ||
    (home_real !== null && path_is_within(providers, home_real))
  )
    return {
      kind: 'error',
      reason: `provider home is inside the providers folder but is not ${expected}: ${home}`,
    };
  return { kind: 'normal' };
}
