import { codex_machine_status } from '../codex/executor.ts';
import { create_codex_status } from '../codex/runtime/status.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import { cloud_child_factory } from '../makers_cloud/child.ts';
import { codex_cloud_driver as driver } from './driver.ts';

const MAKER = new URL('./maker.ts', import.meta.url);

export const executor: ExecutorDriver = {
  child_factory: (host) => cloud_child_factory(driver, MAKER, host),
  catalog: (host, custody) => ({ status: codex_machine_status(host, custody, driver) }),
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
    status: create_codex_status({ catalog: null, read_login_standing: null }, driver),
    dispose: async () => {},
  };
}
