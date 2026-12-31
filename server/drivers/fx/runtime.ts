import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { child_lifetime } from '../../lifecycle/owned_processes.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { acp_home_key } from '../acp/home_key.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import { fx_driver as driver } from './driver.ts';

type Host = Omit<ExecutorDriverHost, 'home'>;

function sign_in_error(error: unknown) {
  return error instanceof RequestError && /\bfx login\b/i.test(error.message)
    ? 'fx needs a provider login. Run `fx login` on this machine.'
    : null;
}

// A version number alone cannot identify the coding agent. Check the command list away from the project and user settings.
async function check_agent(host: Host, signal?: AbortSignal) {
  const check = driver.manifest.program_check!;
  const cwd = await mkdtemp(join(tmpdir(), 'panels-fx-'));
  try {
    const child = host.one_shot_children.spawn(host.executable, [...check.arguments], {
      cwd,
      env: { HOME: cwd, PATH: host.environment.PATH },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: VERSION_PROBE_TIMEOUT_SECONDS * 1000,
      signal,
      killSignal: 'SIGKILL',
    });
    let help = '';
    child.stdout!.setEncoding('utf8').on('data', (text: string) => {
      help += text;
    });
    await child_lifetime(child).closed;
    if (child.exitCode !== 0 || !check.pattern.test(help))
      throw new Error(
        'Set REGULAR_STAFF_FX_EXECUTABLE to the fx.sh coding agent with ACP support. The fx JSON tool cannot run conversations.',
      );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function source(host: Host): AcpCatalog {
  return {
    async environment(env, _cwd, signal) {
      await check_agent(host, signal);
      return env.FX_HOME ? [['FX_HOME', env.FX_HOME]] : [];
    },
    driver,
    launch_args: ['acp'],
    sign_in_error,
    no_models: 'fx offered no models. Check `fx models` on this machine.',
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
      home_key: acp_home_key(driver, host.home_sign_in),
      // The fx ACP guide states that fx skips `resource_link` blocks, so a file attachment would
      // reach the model as nothing. Declare that here so the base refuses it instead.
      ignores_file_links: true,
      async launch(start) {
        const overrides = [
          ...(await command.environment(host.environment, start.workspace_folder)),
        ];
        overrides.push(['REGULAR_STAFF_SERVER_URL', host.panels_server_url]);
        if (root) overrides.push(worker_process_root_environment(root));
        return {
          argv: acp_command(command, host),
          environment_overrides: overrides,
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
