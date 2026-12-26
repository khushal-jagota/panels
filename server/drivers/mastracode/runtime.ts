import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installation, sdk_entry } from './installation.ts';
import {
  error_text,
  normalized_failure_summary,
} from '../../conversation/backends/failure_summary.ts';
import type { CatalogReader } from '../../conversation/snapshot/contracts.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { MODEL_CATALOG_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { expand_path } from '../../environments/paths.ts';
import { child_lifetime } from '../../lifecycle/owned_processes.ts';

import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import { acp_home_key, home_key_needed } from '../acp/home_key.ts';
import { with_home_sign_in } from '../core/home_sign_in.ts';
import type { DriverHost } from '../core/host.ts';
import type { DriverStatus } from '../core/status.ts';
import { mastracode_driver as driver } from './driver.ts';
import { MastraChild, bridge, mastracode_environment } from './child.ts';

type Host = Omit<ExecutorDriverHost, 'home'>;

async function discover(host: Host, executable: string, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-mastracode-'));
  try {
    const home_key = await acp_home_key(driver, host.home_sign_in)?.environment();
    const environment = {
      ...mastracode_environment(host.environment, null),
      ...Object.fromEntries(home_key ?? []),
    };
    const entry = await sdk_entry(executable);
    signal.throwIfAborted();
    const child = host.one_shot_children.spawn(process.execPath, [bridge, entry], {
      cwd,
      env: environment,
      stdio: ['ignore', 'pipe', 'ignore'],
      signal,
      killSignal: 'SIGKILL',
    });
    let output = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    await child_lifetime(child).closed;
    if (child.exitCode !== 0)
      throw new Error('Check the MastraCode npm installation and saved login.');
    const items: unknown = JSON.parse(output);
    if (!Array.isArray(items)) throw new Error('Expected MastraCode models.');
    const models = items.flatMap((id) =>
      typeof id === 'string' ? [model({ model_id: id, display_name: id })] : [],
    );
    if (!models.length)
      return answer({
        diagnoses: [
          home_key ? 'MastraCode listed no models.' : 'Sign in through MastraCode on this machine.',
        ],
      });
    return answer({ models, complete: true });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
function catalog(host: Host | null, custody?: ExecutorCatalogCustody) {
  const closing = new AbortController();
  const reads = new Set<Promise<unknown>>();

  const read_catalog: CatalogReader = async ({ executable_path, signal }) => {
    if (!host) return answer();
    const signals = [
      closing.signal,
      AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000),
    ];
    if (signal) signals.push(signal);
    const run = (cancel?: AbortSignal) =>
      discover(host, executable_path, AbortSignal.any(cancel ? [...signals, cancel] : signals));
    const read = custody ? custody.probe(run) : run();
    reads.add(read);
    try {
      return await read;
    } catch (error) {
      return answer({
        diagnoses: [
          'MastraCode could not list models. ' + normalized_failure_summary(error_text(error)),
        ],
      });
    } finally {
      reads.delete(read);
    }
  };
  const card = with_home_sign_in(
    {
      version_detects_upgrade: false,
      probe: (context) => probe_card({ ...driver, read_identity: null, read_catalog }, context),
    },
    {
      ...driver,
      read_catalog,
      name: 'key',
      needed: home_key_needed(driver),
      home_sign_in: () => host?.home_sign_in,
    },
  );
  const status: DriverStatus = {
    ...card,
    async read_version(environment) {
      const executable = environment.executable_path(driver.manifest.executable.name);
      return executable
        ? ((await installation(executable).catch(() => null))?.version ?? null)
        : null;
    },
    probe: (context) => {
      const environment: typeof context.environment = Object.create(context.environment);
      environment.run = async ([executable]) => {
        const pkg = await installation(executable).catch(() => null);
        return { exit_code: pkg ? 0 : 1, standard_output: pkg?.version ?? '', standard_error: '' };
      };
      return card.probe({ ...context, environment });
    },
  };
  return {
    status,
    async shutdown() {
      closing.abort();
      await Promise.allSettled(reads);
    },
  };
}

function child_factory(host: Host, root?: string): BackendChildFactory {
  return (options) => new MastraChild(host, options, root);
}

export const executor: ExecutorDriver = { child_factory, catalog };

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = catalog(host.test_mode || backend_io_is_test() ? null : local);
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
