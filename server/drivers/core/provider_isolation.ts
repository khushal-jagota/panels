/** A driver is isolated when its machine-owned home sits inside the machine's providers folder. */
import { dirname, resolve } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { resolve_path_sync } from '../../core/path_resolution.ts';

/**
 * The isolated provider home for one driver, or null when the install is not isolated.
 *
 * The machine owns the signal. On an isolated install it sets the driver's home variable to a
 * directory inside its providers folder, which in both unit layouts is the `providers` sibling of
 * PLAN_EXECUTOR_ROOT: Linux executor `<root>/data` -> `<root>/providers`; home-bundled
 * `<root>/machine/data` -> `<root>/machine/providers`. PLAN_EXECUTOR_ROOT and the home variable are
 * set by the machine unit and stripped from the start identity, so neither a start nor an owner
 * shell can forge this value.
 *
 * A normal account that points its own home variable elsewhere is not within the providers folder,
 * so it is never treated as isolated. Both paths are resolved for symlink aliases before the prefix
 * check, so a temp-directory or case alias cannot hide containment. This returns the exact
 * machine-owned directory for the caller to point the provider's state roots at.
 */
export function isolated_provider_home(
  environment: Readonly<NodeJS.ProcessEnv>,
  home_variable: string,
): string | null {
  const executor_root = environment.PLAN_EXECUTOR_ROOT;
  const home = environment[home_variable];
  if (!executor_root || !home) return null;
  const providers = resolve(dirname(resolve(executor_root)), 'providers');
  let resolved_providers: string;
  let resolved_home: string;
  try {
    resolved_providers = resolve_path_sync(providers);
    resolved_home = resolve_path_sync(resolve(home));
  } catch {
    return null;
  }
  return path_is_within(resolved_providers, resolved_home) ? resolve(home) : null;
}
