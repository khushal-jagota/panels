import type { Database } from '../../core/database/contracts.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';

export interface DriverHost {
  readonly database: Database;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly panels_server_url: string;
  readonly worker_process_root: string;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly test_mode: boolean;
  now(): Date;
  executable_on_path(name: string): string;
}
