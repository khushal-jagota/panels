import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { claude_auth_paths, read_claude_auth_freshness } from '../claude/runtime/status.ts';
import { read_claude_identity } from '../claude/runtime/status_readers.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import type { DriverStatus } from '../core/status.ts';
import { cloud_child_factory } from '../makers_cloud/child.ts';
import { claude_cloud_driver as driver } from './driver.ts';

const MAKER = new URL('./maker.ts', import.meta.url);
/** The person chooses the model and the effort on the website of Claude, in the scheduled task. */
const MODEL = model({
  model_id: 'scheduled-task',
  display_name: 'The model of the scheduled task',
});

function status(freshness?: () => string): DriverStatus {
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
          read_catalog: async () =>
            answer({ models: [MODEL], default_model_id: MODEL.model_id, complete: true }),
        },
        context,
      ),
  };
}
export const executor: ExecutorDriver = {
  child_factory: (host) => cloud_child_factory(driver, MAKER, host),
  catalog({ home, environment }) {
    const paths = home === null ? null : claude_auth_paths(home, environment);
    return { status: status(paths ? () => read_claude_auth_freshness(paths) : undefined) };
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
    status: status(),
    dispose: async () => {},
  };
}
