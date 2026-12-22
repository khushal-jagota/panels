/** Whether a driver runs against an isolated provider home, decided from the machine-owned signal. */
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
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
 * Classify one driver's provider home from the environment.
 *
 * The machine owns the signal. On an isolated install it sets the driver's home variable to the
 * directory `<providers>/<isolated_directory_name>`, where the providers folder is the `providers`
 * sibling of PLAN_EXECUTOR_ROOT in both unit layouts: Linux executor `<root>/data` ->
 * `<root>/providers`; home-bundled `<root>/machine/data` -> `<root>/machine/providers`. Both
 * variables are machine-owned and stripped from the start identity, so a start cannot forge them.
 *
 * The authorized directory is anchored to the PHYSICAL install root: PLAN_EXECUTOR_ROOT and the
 * providers folder are resolved through symlinks, so a legitimate alias of the installation (for
 * example a symlinked root, or the installer storing the home through its own `resolved_path`)
 * still matches, while a link that redirects the provider directory OUT of the providers folder
 * does not. The leaf itself is not followed when deciding intent, only when verifying safety.
 *
 * Results:
 * - `isolated`: the home resolves to exactly this driver's physical directory inside the providers
 *   folder. `home` is that physical path.
 * - `error`: the home is associated with the machine providers folder but is not that exact
 *   directory - the providers folder itself, another driver's directory, a descendant, or this
 *   driver's slot whose directory is missing or whose link escapes the folder. The caller must
 *   refuse: never fall back to the shared account on this failure.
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

  // Anchor to the physical install root. Resolve the providers folder itself (so a legitimate root
  // alias collapses), but do not follow a link on the provider leaf.
  const root = real_path(executor_root) ?? resolve(executor_root);
  const providers_folder = join(dirname(root), 'providers');
  const providers = real_path(providers_folder) ?? resolve(providers_folder);
  const slot = join(providers, isolated_directory_name);

  const home = resolve(configured);
  const home_real = real_path(home);

  // Isolated only when the home resolves to exactly this driver's physical directory, so a link
  // that escapes the providers folder (home_real elsewhere) does not qualify.
  if (home_real === slot) return { kind: 'isolated', home: slot };

  // Associated with the machine providers folder, but not that exact directory: resolved into the
  // folder, lexically inside it (for a path that does not exist yet), or naming this driver's slot
  // by resolved parent (a missing leaf reached through a root alias). Any of these must refuse.
  const home_parent = real_path(dirname(home)) ?? resolve(dirname(home));
  const associated =
    (home_real !== null && path_is_within(providers, home_real)) ||
    path_is_within(providers, home) ||
    (basename(home) === isolated_directory_name && home_parent === providers);
  if (!associated) return { kind: 'normal' };
  if (home_real === null)
    return {
      kind: 'error',
      reason: `isolated provider directory is missing or unresolved: ${slot}`,
    };
  return {
    kind: 'error',
    reason: `provider home ${home} is inside the providers folder but is not ${slot}`,
  };
}
