/** Whether a driver runs against an isolated provider home, decided from the machine-owned signal. */
import { lstatSync, readlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';

export type ProviderIsolation =
  | { readonly kind: 'isolated'; readonly home: string }
  | { readonly kind: 'normal' }
  | { readonly kind: 'error'; readonly reason: string };

/**
 * Resolve symlinks the way the installer does when it stores a provider home - following links but
 * keeping a missing tail (`server/environments/paths.ts` `resolved_path`), in a synchronous form.
 * `realpathSync` cannot be used here because it fails on a path whose final components do not exist
 * yet, which is exactly an isolated install before OpenCode has created its directory. Total: a
 * missing component or a symlink loop stops resolution and keeps the path as-is rather than throwing.
 */
export function resolve_links(path: string): string {
  const active = new Set<string>();
  function walk(value: string, base: string): string {
    let current = isAbsolute(value) ? '/' : base;
    for (const part of value.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        current = dirname(current);
        continue;
      }
      const candidate = (current === '/' ? '' : current) + '/' + part;
      let entry;
      try {
        entry = lstatSync(candidate);
      } catch {
        current = candidate; // missing tail: keep it
        continue;
      }
      if (entry.isSymbolicLink()) {
        if (active.has(candidate)) {
          current = candidate; // link loop: stop, keep
          continue;
        }
        active.add(candidate);
        try {
          current = walk(readlinkSync(candidate), current);
        } catch {
          current = candidate;
        } finally {
          active.delete(candidate);
        }
      } else current = candidate;
    }
    return current;
  }
  return walk(path, process.cwd());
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
 * sibling of REGULAR_STAFF_EXECUTOR_ROOT in both unit layouts (Linux executor `<root>/data` ->
 * `<root>/providers`; home-bundled `<root>/machine/data` -> `<root>/machine/providers`). Both
 * variables are machine-owned and stripped from the start identity, so a start cannot forge them.
 *
 * The reserved path is anchored to the installation parent (the directory that holds both `data`
 * and `providers`), resolved with `resolve_links` so a legitimate alias of the installation
 * collapses even when the provider directory does not exist yet. The installer stores the home
 * through the same resolution, so the configured value is matched against the reserved path, its
 * link-resolved form, or the configured value's own link-resolved form - lexically and through
 * links, with missing tails tolerated. The providers folder and the leaf are then checked by their
 * own entry (`path_entry`), so a link that escapes the installation at either is refused.
 *
 * Results:
 * - `isolated`: the home is the reserved slot, inside a real providers folder, itself a real
 *   directory or truly absent (OpenCode creates it later). `home` is the reserved path.
 * - `error`: the home is the reserved slot but unsafe (providers folder missing or a link, slot a
 *   link, broken, or a resolution error), or the home is inside the providers folder but is not the
 *   slot. The caller must refuse: never fall back to the shared account on this failure.
 * - `normal`: the home variable is unset, or has nothing to do with the providers folder. A normal
 *   or custom account is left untouched.
 */
export function provider_isolation(
  environment: Readonly<NodeJS.ProcessEnv>,
  home_variable: string,
  isolated_directory_name: string,
): ProviderIsolation {
  const executor_root = environment.REGULAR_STAFF_EXECUTOR_ROOT;
  const configured = environment[home_variable];
  if (!executor_root || !configured) return { kind: 'normal' };

  // Installation parent resolved through links (keeping missing tails), then the providers sibling
  // and the leaf joined lexically - NOT followed - so a link at either escapes the installation.
  const parent = resolve_links(dirname(resolve(executor_root)));
  const providers = join(parent, 'providers');
  const expected = join(providers, isolated_directory_name);

  const home_lexical = resolve(configured);
  const home_resolved = resolve_links(home_lexical);
  const expected_resolved = resolve_links(expected);

  const names_reserved =
    home_lexical === expected || home_resolved === expected || home_resolved === expected_resolved;

  if (names_reserved) {
    if (path_entry(providers) !== 'dir')
      return {
        kind: 'error',
        reason: 'the providers folder is missing or is not a real directory',
      };
    const slot = path_entry(expected);
    if (slot === 'symlink')
      return {
        kind: 'error',
        reason: 'the reserved provider directory is a link, not a directory',
      };
    if (slot === 'other')
      return { kind: 'error', reason: 'the reserved provider directory could not be resolved' };
    // 'dir' or 'absent': the exact reserved path inside a real providers folder.
    return { kind: 'isolated', home: expected };
  }

  // Not the reserved slot. A home that still sits inside the machine providers folder is not an
  // ordinary external config; refuse rather than guess. Anything else is a normal/custom account.
  if (path_is_within(providers, home_lexical) || path_is_within(providers, home_resolved))
    return {
      kind: 'error',
      reason: 'the provider home is inside the providers folder but is not the reserved directory',
    };
  return { kind: 'normal' };
}
