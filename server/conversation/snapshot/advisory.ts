import { local_action } from './contracts.ts';
import { managed_root, managed_advisory } from './bundled.ts';
import type { ProbeRecipe } from '../../drivers/core/status.ts';
import type { BackendProbeEnvironment, BackendUpdateAdvisory } from './contracts.ts';
import { classify_install_method, has_update_recipe } from './logic/install.ts';
import { version_is_newer } from './logic/versions.ts';
import { REGISTRY_LOOKUP_TIMEOUT_SECONDS } from './configuration.ts';
export function updates_beside_active_files(advisory: BackendUpdateAdvisory): boolean {
  const action = advisory[local_action];
  return !!action && ('beside' in action || 'pkg' in action);
}
export function administrator_advisory(command: readonly string[]): BackendUpdateAdvisory {
  return {
    [local_action]: { command },
    install_method: 'native',
    update_command: ['Administrator-configured update'],
    latest_version: null,
    update_available: false,
    detail: 'Use the update command set by the machine administrator.',
  };
}
export async function update_advisory(
  recipe: ProbeRecipe,
  executable_path: string,
  version: string | null,
  environment: BackendProbeEnvironment,
  signal?: AbortSignal,
): Promise<BackendUpdateAdvisory | null> {
  if (!has_update_recipe(recipe)) return null;
  const installation = classify_install_method(
    recipe,
    executable_path,
    environment.real_path(executable_path),
    environment.real_path(environment.user_local_npm_prefix()),
  );
  const read_only =
    installation?.npm_prefix && !environment.prefix_is_owned_and_writable(installation.npm_prefix);
  if (
    environment.install_bundled &&
    recipe.registry_package_name &&
    (executable_path.includes('/agent_backends/node_modules/') ||
      executable_path.startsWith(
        managed_root(environment.user_local_npm_prefix(), recipe.executable_name) + '/',
      ) ||
      read_only)
  )
    return managed_advisory(installation?.registry_package ?? recipe.registry_package_name);
  if (!installation || read_only) {
    const command = environment.site_updater?.(executable_path);
    return command
      ? administrator_advisory(command)
      : {
          install_method: 'manual_only',
          update_command: null,
          latest_version: null,
          update_available: false,
          detail:
            recipe.manual_only_detail +
            ' The administrator can specify its updater in /etc/panels/backend-updates.json.',
        };
  }
  const { method: install_method, command, registry_package } = installation;
  // A package manager found outside the service PATH must use the same search as the CLI.
  const [runner, ...args] = command;
  const update_command =
    runner && !runner.includes('/')
      ? [environment.executable_path(runner) ?? runner, ...args]
      : command;
  const latest_version = registry_package
    ? await environment
        .latest_released_version(registry_package, {
          timeout_seconds: REGISTRY_LOOKUP_TIMEOUT_SECONDS,
        })
        .catch((error: unknown) => {
          // The read's time ended. The update itself is known without the newest version.
          if (signal?.aborted) return null;
          throw error;
        })
    : null;
  const update_available =
    latest_version !== null && version !== null && version_is_newer(latest_version, version);
  const detail =
    latest_version === null || version === null
      ? 'Run the updater on this machine to check for a new version.'
      : update_available
        ? `Version ${latest_version} is available.`
        : 'This is the newest published version.';
  return {
    ...(install_method === 'native' && recipe.native_update_beside_active_files
      ? { [local_action]: { beside: true as const } }
      : {}),
    install_method,
    update_command,
    latest_version,
    update_available,
    detail,
  };
}
