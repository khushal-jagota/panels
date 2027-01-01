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

/** The sign-in of the home, on a machine that has none of its own. */
export interface HomeSignInOnMachine {
  /** This command prints the secret. It waits while the home is away. */
  readonly command: string;
  readonly args: readonly string[];
  /** The last answer of the home. `unknown`: it did not answer yet. */
  readonly state: 'signed_in' | 'signed_out' | 'unknown';
  /** The secret itself, only for the environment of the agent at its launch. It waits while the home is away. Null: only a person at the home can help. */
  secret(): Promise<string | null>;
  /** Asks the home first if this machine holds no secret now. */
  check(): Promise<HomeSignInOnMachine['state']>;
}
export interface ShellCommands {
  readonly panels_command: boolean;
  readonly staff_command: boolean;
  readonly non_login_path?: string;
}
export interface ExecutorDriverHost {
  readonly shell_commands?: ShellCommands;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly panels_server_url: string;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly executable: string;
  readonly home: string | null;
  /** The private folder of one conversation with this account. It stays until its owner is deleted. */
  readonly make_chat_folder?: () => string;
  /** Each such folder of this account on disk. */
  readonly chat_folders?: () => string[];
  /** Read it at each use, because the home can change it. Absent: the agent uses its own sign-in. */
  readonly home_sign_in?: HomeSignInOnMachine;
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
  /** The IDs for a sign-out of the kind `each_saved_login`, in the environment of that sign-out. */
  readonly saved_logins?: (environment: ExecutorDriverHost['environment']) => readonly string[];
  /**
   * For a program whose sign-out ends the login at the provider, also for each copy of it. False
   * only if no login in one folder can also be in the other.
   */
  readonly can_share_a_login?: (folder: string, other_folder: string) => boolean;
  /**
   * Ends what the program leaves running with this account, but nothing that the person started. It
   * throws if that did not end.
   */
  readonly stop_leftover?: (
    host: Pick<
      ExecutorDriverHost,
      'environment' | 'executable' | 'child_processes' | 'chat_folders'
    >,
  ) => Promise<void>;
  /** The same for one conversation. */
  readonly stop_chat?: (
    host: Pick<ExecutorDriverHost, 'environment' | 'executable' | 'child_processes'>,
    chat_folder: string,
  ) => Promise<void>;
  /**
   * True if this computer has something that stops the driver from switching off an old copy,
   * such as an add-on of the person or the settings of a company.
   */
  readonly keeps_old_copies?: (
    host: Pick<ExecutorDriverHost, 'environment' | 'executable' | 'home'>,
  ) => Promise<boolean>;
  child_factory(host: ExecutorDriverHost): BackendChildFactory;
  /** Answers with none of the agent's own tools. Absent: the memory asks in a conversation. */
  answer_question?(host: ExecutorDriverHost, question: AgentQuestion): Promise<AgentAnswer>;
  catalog(host: ExecutorDriverHost, custody: ExecutorCatalogCustody): ExecutorCatalogSource;
}
