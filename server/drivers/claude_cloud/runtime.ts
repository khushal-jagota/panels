import { model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { CatalogReader } from '../../conversation/snapshot/contracts.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { claude_machine_models } from '../claude/executor.ts';
import type { ClaudeModelCatalogSource } from '../claude/runtime/contracts.ts';
import { claude_auth_paths, read_claude_auth_freshness } from '../claude/runtime/status.ts';
import { claude_catalog_reader, read_claude_identity } from '../claude/runtime/status_readers.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import type { DriverStatus } from '../core/status.ts';
import { cloud_child_factory } from '../makers_cloud/child.ts';
import { claude_cloud_driver as driver } from './driver.ts';

const MAKER = new URL('./maker.ts', import.meta.url);
/** A scheduled task takes the full name of a model, and no effort. */
function cloud_models(source: ClaudeModelCatalogSource | null): CatalogReader {
  const read = claude_catalog_reader(source);
  return async (request) => {
    const { models, ...rest } = await read(request);
    const names = new Map(
      models.map((one) => [one.resolved_model_id ?? one.model_id, one.display_name] as const),
    );
    return {
      ...rest,
      models: [...names].map(([model_id, display_name]) => model({ model_id, display_name })),
      reasoning_effort_options: [],
    };
  };
}

function status(source: ClaudeModelCatalogSource | null, freshness?: () => string): DriverStatus {
  return {
    version_detects_upgrade: true,
    ...(freshness ? { freshness_key: freshness } : {}),
    probe: (context) =>
      probe_card(
        {
          driver_kind: driver.driver_kind,
          manifest: driver.manifest,
          // An API key of the machine opens no cloud session.
          read_identity: (outcome) => read_claude_identity(outcome, {}),
          read_catalog: cloud_models(source),
        },
        context,
      ),
  };
}
export const executor: ExecutorDriver = {
  child_factory: (host) => cloud_child_factory(driver, MAKER, host),
  catalog(host, custody) {
    const { home, environment } = host;
    const paths = home === null ? null : claude_auth_paths(home, environment);
    return {
      status: status(
        claude_machine_models(host, custody),
        paths ? () => read_claude_auth_freshness(paths) : undefined,
      ),
    };
  },
};
export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { driver_kind, capabilities, plan_selection_transition, manifest } = driver;
  return {
    ...{ instance_id: input.instance_id, driver_kind, capabilities, plan_selection_transition },
    supervises_local_launches: true,
    child_factory: cloud_child_factory(
      driver,
      MAKER,
      { ...host, executable: host.executable_on_path(manifest.executable.name) },
      host.worker_process_root,
    ),
    // Only the machine code can run it, and it reads the state there.
    status: status(null),
    dispose: async () => {},
  };
}
