import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import type { ModelCatalogCleanupFailed } from '../../conversation/backends/catalog_cleanup.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
} from '../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import type { BackendUsageAdapter } from '../../conversation/backend_usage/contracts.ts';
import type { DriverSignInController } from './sign_in.ts';
import type { DriverStatus } from './status.ts';

export interface ExecutorDriverHost {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly panels_server_url: string;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly executable: string;
  readonly home: string | null;
}
export interface ExecutorCatalogCustody {
  probe<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T>;
  retain(error: ModelCatalogCleanupFailed): Error;
  log(error: unknown): void;
  stop_options(): StopOptions | undefined;
}
export interface ExecutorCatalogSource {
  readonly sign_in?: DriverSignInController;
  readonly allowance_usage?: BackendUsageAdapter;
  readonly status: DriverStatus;
  cancel?(reason: unknown): Promise<void>;
  shutdown?(): Promise<void>;
}
export interface ExecutorDriver {
  readonly sign_in_environment?: (
    environment: ExecutorDriverHost['environment'],
  ) => readonly (readonly [string, string])[];
  /**
   * For a program whose sign-out ends the login at the provider, also for each copy of it. False
   * only if the logins in the two folders are surely different.
   */
  readonly can_share_a_login?: (folder: string, other_folder: string) => boolean;
  child_factory(host: ExecutorDriverHost): BackendChildFactory;
  catalog(host: ExecutorDriverHost, custody: ExecutorCatalogCustody): ExecutorCatalogSource;
}
