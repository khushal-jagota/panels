import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import type { ModelCatalogCleanupFailed } from '../../conversation/backends/catalog_cleanup.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
} from '../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import type { BackendUsageAdapter } from '../../conversation/backend_usage/contracts.ts';
import type { AgentAnswer, AgentQuestion } from './question.ts';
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
  child_factory(host: ExecutorDriverHost): BackendChildFactory;
  /** Answers with none of the agent's own tools. Absent: the memory asks in a conversation. */
  answer_question?(host: ExecutorDriverHost, question: AgentQuestion): Promise<AgentAnswer>;
  catalog(host: ExecutorDriverHost, custody: ExecutorCatalogCustody): ExecutorCatalogSource;
}
