import { dirname } from 'node:path';
import type { BuiltInDriverFacts } from '../../../drivers/built_in_manifests.ts';
import type { ProbeRecipe } from '../../../drivers/core/status.ts';
import type { BackendInstallMethod } from '../contracts.ts';

export function has_update_recipe(recipe: ProbeRecipe): boolean {
  return (
    recipe.registry_package_name !== null ||
    recipe.native_update_command !== null ||
    !!recipe.python_tool ||
    !!recipe.homebrew_packages?.length
  );
}

/** False for an agent that uses the program of another agent. */
export function checks_for_updates(driver: BuiltInDriverFacts): boolean {
  return driver.client.machine_named === true || has_update_recipe(driver.manifest.status_recipe);
}

interface Installation {
  method: Exclude<BackendInstallMethod, 'manual_only'>;
  command: readonly string[];
  registry_package?: string;
  npm_prefix?: string;
}

export function classify_install_method(
  recipe: ProbeRecipe,
  executable: string,
  real: string,
  local: string,
): Installation | null {
  const home = dirname(local);
  const brew =
    /^(\/opt\/homebrew|\/usr\/local|\/home\/linuxbrew\/\.linuxbrew)\/(Cellar|Caskroom)\/([^/]+)\//.exec(
      real,
    );
  if (brew) {
    const [, prefix, cell, token] = brew;
    if (!token || !recipe.homebrew_packages?.includes(token)) return null;
    return {
      method: 'homebrew',
      command: [
        prefix + '/bin/brew',
        'upgrade',
        cell === 'Caskroom' ? '--cask' : '--formula',
        token,
      ],
    };
  }
  const tool = recipe.python_tool;
  if (tool) {
    const suffix = '/' + tool + '/bin/' + recipe.executable_name;
    if (real === local + '/share/uv/tools' + suffix)
      return { method: 'native', command: ['uv', 'tool', 'upgrade', tool] };
    if (
      real === local + '/share/pipx/venvs' + suffix ||
      real === home + '/.local/pipx/venvs' + suffix
    )
      return { method: 'native', command: ['pipx', 'upgrade', tool] };
  }
  const markers = recipe.native_path_marker;
  const paths = typeof markers === 'string' ? [markers] : markers;
  if (
    recipe.native_update_command &&
    paths?.some((marker) =>
      marker.endsWith('/') ? real.startsWith(home + marker) : real === home + marker,
    )
  ) {
    return {
      method: 'native',
      command: recipe.native_update_command.map((part) =>
        part === recipe.executable_name ? executable : part,
      ),
    };
  }

  if (!recipe.registry_package_name) return null;
  const packages = [recipe.registry_package_name, ...(recipe.other_registry_packages ?? [])];
  const pnpm = [local + '/share/pnpm', home + '/Library/pnpm'].find(
    (root) =>
      real.startsWith(root + '/global/') ||
      real === root + '/' + recipe.executable_name ||
      real === root + '/bin/' + recipe.executable_name,
  );
  if (pnpm) {
    // A shim alone cannot distinguish two distributions of the same executable.
    const package_name = real.startsWith(pnpm + '/global/')
      ? packages.find((name) => real.includes('/node_modules/' + name + '/'))
      : packages.length === 1
        ? recipe.registry_package_name
        : null;
    if (!package_name) return null;
    return {
      method: 'pnpm_global',
      command: ['pnpm', 'update', '--global', '--latest', package_name],
      registry_package: package_name,
    };
  }
  for (const name of packages) {
    if (real.startsWith(home + '/.bun/install/global/node_modules/' + name + '/')) {
      return {
        method: 'bun_global',
        command: ['bun', 'add', '--global', name + '@latest'],
        registry_package: name,
      };
    }
    const position = real.indexOf('/lib/node_modules/' + name + '/');
    if (position <= 0) continue;
    const prefix = real.slice(0, position);
    if (prefix.includes('/node_modules/')) return null;
    return {
      method: 'npm_global',
      command: ['npm', 'install', '--global', '--prefix', prefix, name + '@latest'],
      registry_package: name,
      npm_prefix: prefix,
    };
  }
  return null;
}
