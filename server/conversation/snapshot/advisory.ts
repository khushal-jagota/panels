import { local_action } from './contracts.ts';
import { is_release_copy, managed_root, managed_advisory } from './bundled.ts';
import type { ProbeRecipe } from '../../drivers/core/status.ts';
import type { AccountInstall } from '../../drivers/core/account_install.ts';
import type { BackendProbeEnvironment, BackendUpdateAdvisory } from './contracts.ts';
import { classify_install_method, has_update_recipe } from './logic/install.ts';
import { version_is_newer } from './logic/versions.ts';
import { REGISTRY_LOOKUP_TIMEOUT_SECONDS } from './configuration.ts';
export function updates_beside_active_files(advisory: BackendUpdateAdvisory): boolean {
  const action = advisory[local_action];
  return !!action && ('beside' in action || 'source' in action);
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
/** A package without an entry of its own keeps its install script, as before there were entries. */
function npm_source(name: string, account_install?: AccountInstall): AccountInstall {
  return account_install?.kind === 'npm' && account_install.package === name
    ? account_install
    : { kind: 'npm', package: name, runs_own_script: true };
}
export async function update_advisory(
  recipe: ProbeRecipe,
  executable_path: string,
  version: string | null,
  environment: BackendProbeEnvironment,
  account_install?: AccountInstall,
  registry_unavailable?: () => void,
): Promise<BackendUpdateAdvisory | null> {
  const managed = executable_path.startsWith(
    managed_root(environment.user_local_npm_prefix(), recipe.executable_name) + '/',
  );
  if (!has_update_recipe(recipe) && !(managed && account_install)) return null;
  const lookup = (registry_package: string) =>
    environment.latest_released_version(registry_package, {
      timeout_seconds: REGISTRY_LOOKUP_TIMEOUT_SECONDS,
    });
  const published = (latest_version: string | null) => {
    const update_available =
      latest_version !== null && version !== null && version_is_newer(latest_version, version);
    const detail =
      latest_version === null || version === null
        ? 'Run the updater on this machine to check for a new version.'
        : update_available
          ? `Version ${latest_version} is available.`
          : 'This is the newest published version.';
    return { latest_version, update_available, detail };
  };
  const copy_advisory = async (source: AccountInstall): Promise<BackendUpdateAdvisory> => {
    const advisory = managed_advisory(source);
    if (source.kind !== 'npm') return advisory;
    const latest_version = await lookup(source.package);
    if (latest_version === null) registry_unavailable?.();
    return { ...advisory, ...published(latest_version) };
  };
  const installation = classify_install_method(
    recipe,
    executable_path,
    environment.real_path(executable_path),
    environment.real_path(environment.user_local_npm_prefix()),
  );
  // The engine updates its own copy the way it installed it, from the package the copy came from.
  if (managed && environment.install_bundled && account_install) {
    const from = installation?.registry_package;
    const ended = account_install.kind === 'npm' ? account_install.ended_packages : undefined;
    return copy_advisory(
      from && !ended?.includes(from) ? npm_source(from, account_install) : account_install,
    );
  }
  const read_only =
    installation?.npm_prefix && !environment.prefix_is_owned_and_writable(installation.npm_prefix);
  // A package manager replaces the files that open agents still read. A copy leaves them alone.
  if (
    environment.install_bundled &&
    recipe.registry_package_name &&
    (is_release_copy(executable_path) || managed || installation?.registry_package)
  )
    return copy_advisory(
      npm_source(installation?.registry_package ?? recipe.registry_package_name, account_install),
    );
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
  const latest_version = registry_package ? await lookup(registry_package) : null;
  if (registry_package && latest_version === null) registry_unavailable?.();
  return {
    ...(install_method === 'native' && recipe.native_update_beside_active_files
      ? { [local_action]: { beside: true as const } }
      : {}),
    install_method,
    update_command,
    ...published(latest_version),
  };
}
