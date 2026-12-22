/**
 * The launch bootstrap still creates its own cgroup on Linux; the real cgroup primitives are here
 * so cleanup removes it and a stop's kill reaches it.
 */
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { DarwinWorkerProcesses } from '../../platform_runtime/darwin/worker_processes.ts';
import { LinuxWorkerProcesses } from '../../platform_runtime/linux/worker_processes.ts';
import { WorkerCgroups } from '../../platform_runtime/linux/worker_cgroups.ts';
import { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';

class UncontainedLinuxWorkerProcesses extends LinuxWorkerProcesses {
  override readonly requires_containment = false as true;
}
export function uncontained_worker_supervision(
  one_shot_children: OwnedOneShotChildren,
): WorkerSupervisionRuntime {
  if (process.platform === 'darwin')
    return new WorkerSupervisionRuntime({
      primitives: new DarwinWorkerProcesses({
        children: one_shot_children,
        clock: monotonic_seconds,
      }),
      clock: monotonic_seconds,
    });
  return new WorkerSupervisionRuntime({
    primitives: new UncontainedLinuxWorkerProcesses({ clock: monotonic_seconds }),
    cgroups: new WorkerCgroups(),
    clock: monotonic_seconds,
  });
}
