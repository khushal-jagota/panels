/** Whether a driver runs against an isolated provider home, decided from the machine-owned signal. */
import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';

export type ProviderIsolation =
  | { readonly kind: 'isolated'; readonly home: string }
  | { readonly kind: 'normal' }
  | { readonly kind: 'error'; readonly reason: string };

function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Classify one driver's provider home from the environment.
 *
 * The machine owns the signal. On an isolated install it sets the driver's home variable to the
 * exact directory `<providers>/<isolated_directory_name>`, where the providers folder is the
 * `providers` sibling of PLAN_EXECUTOR_ROOT in both unit layouts: Linux executor `<root>/data` ->
 * `<root>/providers`; home-bundled `<root>/machine/data` -> `<root>/machine/providers`. Both
 * variables are machine-owned and stripped from the start identity, so a start cannot forge them.
 *
 * The two variables can hold different spellings of the same directory: the installer stores the
 * provider home through a full symlink resolution (`resolved_path`) while PLAN_EXECUTOR_ROOT keeps
 * the configured spelling, so an installation reached through a symlinked root yields an aliased
 * home. We therefore compare real paths, not string prefixes.
 *
 * Results:
 * - `isolated`: the home resolves to exactly this driver's directory (a valid alias still matches).
 * - `error`: the home is inside the machine providers folder but is not exactly this driver's
 *   directory (the providers root, another driver, a descendant), or this driver's directory is
 *   missing or its link is broken or escapes. The caller must refuse: never fall back to the shared
 *   account on this failure.
 * - `normal`: the home variable is unset, or points outside the machine providers folder. A normal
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

  const providers_root = resolve(dirname(resolve(executor_root)), 'providers');
  const expected = resolve(providers_root, isolated_directory_name);
  const home = resolve(configured);

  const real_expected = real(expected);
  const real_home = real(home);

  // Exact match by real path first, so an installation reached through a symlink still matches.
  if (real_expected !== null && real_home !== null && real_expected === real_home)
    return { kind: 'isolated', home: expected };

  // Not this driver's exact directory. Decide whether the home still lands inside the machine's own
  // providers folder: by real path when both resolve, else by path components. Inside the folder but
  // not this directory - another driver, the providers root, a descendant, or a broken or escaped
  // link - is a refusal. Outside the folder is a normal or custom account.
  const real_providers = real(providers_root);
  const inside =
    (real_providers !== null && real_home !== null && path_is_within(real_providers, real_home)) ||
    path_is_within(providers_root, home);
  if (!inside) return { kind: 'normal' };

  if (real_expected === null)
    return {
      kind: 'error',
      reason: `isolated provider directory missing or unresolved: ${expected}`,
    };
  if (real_home === null)
    return { kind: 'error', reason: `isolated provider home could not be resolved: ${configured}` };
  return {
    kind: 'error',
    reason: `expected isolated provider directory ${expected}, got ${configured}`,
  };
}
