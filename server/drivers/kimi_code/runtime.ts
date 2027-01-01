import { ensure_cli_compatible } from '../../conversation/backends/cli_compatibility.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { is_login_refusal } from '../acp/sign_in_error.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import { kimi_code_driver as driver } from './driver.ts';

type Host = Omit<ExecutorDriverHost, 'home'>;

function sign_in_error(error: unknown) {
  return is_login_refusal(error)
    ? 'Kimi Code CLI requires authentication. Run `kimi login` on this machine.'
    : null;
}

function configuration(env: DriverHost['environment']): (readonly [string, string])[] {
  return env.KIMI_CODE_HOME ? [['KIMI_CODE_HOME', env.KIMI_CODE_HOME]] : [];
}

// Legacy Kimi also runs kimi acp, and before 2.9.0 a failed turn can look successful.
function source(host: Host): AcpCatalog {
  return {
    async environment(env, _cwd, signal) {
      await ensure_cli_compatible(driver.driver_kind, host.executable, {
        children: host.one_shot_children,
        environment: env,
        signal,
      });
      return configuration(env);
    },
    driver,
    launch_args: ['acp'],
    sign_in_error,
    no_models: 'Kimi Code CLI offered no models. Check /model in `kimi` on this machine.',
  };
}

function catalog(host: Host, custody?: ExecutorCatalogCustody) {
  return create_catalog(source(host), host, custody);
}

function child_factory(host: Host, root?: string) {
  const command = source(host);
  return create_acp_child_factory(
    {
      label: driver.client.label,
      requires_sign_in: sign_in_error,
      async launch(start) {
        const overrides = [
          ...(await command.environment(host.environment, start.workspace_folder)),
        ];
        overrides.push(['REGULAR_STAFF_SERVER_URL', host.panels_server_url]);
        if (root) overrides.push(worker_process_root_environment(root));
        return {
          argv: acp_command(command, host),
          environment_overrides: overrides,
          // A server of the session replaces the one with the same name. This one ends at once.
          mcp_servers: start.old_copies_off?.map(({ name }) => ({
            ...{ name, command: 'true', args: [], env: [] },
          })),
          inherited_environment: host.environment,
        };
      },
    },
    host,
  );
}

export const executor: ExecutorDriver = { child_factory, catalog };

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = create_catalog(
    source(local),
    host.test_mode || backend_io_is_test() ? null : host,
  );
  return {
    instance_id: input.instance_id,
    driver_kind,
    capabilities,
    plan_selection_transition,
    supervises_local_launches: true,
    child_factory: child_factory(local, host.worker_process_root),
    status: models.status,
    dispose: models.shutdown,
  };
}
