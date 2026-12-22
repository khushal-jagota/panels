import type { AcpFlavor, AcpLaunch } from './flavor.ts';
import { acp_command, create_catalog, type AcpCatalog } from './catalog.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { create_acp_child_factory } from './child.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';

type AcpLaunchHost = Pick<
  ExecutorDriverHost,
  'executable' | 'panels_server_url' | 'environment' | 'child_processes' | 'worker_supervision'
>;

/**
 * Build one launch's argv and environment overrides. Called at launch time (not at instance
 * construction), so a driver whose `configuration` throws to refuse an unsafe setup fails only the
 * launching conversation. The throw surfaces in AcpBackendChild.start, before any process is
 * spawned, wrapped as BackendSpawnFailed.
 */
export function acp_launch(
  source: AcpCatalog,
  configuration: (environment: DriverHost['environment']) => (readonly [string, string])[],
  host: AcpLaunchHost,
  root?: string,
): AcpLaunch {
  const overrides = configuration(host.environment);
  overrides.push(['PLAN_SERVER_URL', host.panels_server_url]);
  if (root) overrides.push(worker_process_root_environment(root));
  return {
    argv: acp_command(source, host.executable),
    environment_overrides: overrides,
    inherited_environment: host.environment,
  };
}

export function acp_runtime(
  source: AcpCatalog,
  flavor: Omit<AcpFlavor, 'launch'>,
  configuration: (environment: DriverHost['environment']) => (readonly [string, string])[],
) {
  function child_factory(host: AcpLaunchHost, root?: string) {
    // Compute the child environment at launch, not at instance construction, so a driver that
    // refuses an unsafe configuration (by throwing) fails only the conversation that launches it.
    // A throw here would otherwise make this backend's registry entry unavailable, which the
    // conversation core rejects for every backend at once (drivers/core/registry.ts build_entry;
    // conversation/system.ts live-entry invariant).
    return create_acp_child_factory(
      { ...flavor, launch: () => acp_launch(source, configuration, host, root) },
      host,
    );
  }

  const executor: ExecutorDriver = {
    child_factory,
    catalog: (host, custody) => create_catalog(source, host, custody),
  };

  function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
    const { manifest, driver_kind, capabilities, plan_selection_transition } = source.driver;
    const executable =
      executable_override(manifest.executable, host.environment, expand_path) ??
      host.executable_on_path(manifest.executable.name);
    const catalog = create_catalog(source, host.test_mode || backend_io_is_test() ? null : host);
    return {
      instance_id: input.instance_id,
      driver_kind,
      capabilities,
      plan_selection_transition,
      supervises_local_launches: true,
      child_factory: child_factory({ ...host, executable }, host.worker_process_root),
      status: catalog.status,
      dispose: catalog.shutdown,
    };
  }
  return { executor, create_instance };
}
