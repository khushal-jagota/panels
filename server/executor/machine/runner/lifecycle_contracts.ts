/** The complete local runner owns command, native and source work. Storage stays with its host. */
import type { SimulatorClones } from '../simulators/clones.ts';
import type { KeptWork, TicketPullRequest, WorkerSetupReport } from '../../wire.generated.ts';
import type {
  BackendEventSink,
  BackendEventValue,
} from '../../../conversation/backends/contracts.ts';
import type {
  ChildCommand,
  ChildReference,
  CommandOutcome,
  TurnToken,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import type { CleanupReconciliationDependencies } from '../cleanup_contracts.ts';
import type {
  WorkspaceIdentity,
  WorkspaceOptions,
  WorkspaceState,
} from '../../../ticket_workspaces/contracts.ts';
import type { MailboxRunner } from '../mailbox/contracts.ts';
import type { OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import type {
  MachineChildStateContract,
  MachineCommandDependencies,
  MachineOutputPublication,
} from './command_contracts.ts';
import type {
  MachineNativeChildrenContract,
  MachineNativeChildrenOptions,
  MachineRunningChild,
} from './contracts.ts';
import type { MachineSourceWorkContract } from './retirement_contracts.ts';
import type { HomeDepartures } from '../transport/home_departure.ts';
import type { MoveFilesAnswer } from '../transport/artifact_sync.ts';
import type { MachineMaintenanceContract } from './maintenance_contracts.ts';
import type { MachineRunnerLifetimeContract } from './lifetime_contracts.ts';

export interface MachineEventsDependencies {
  readonly native_children: MachineNativeChildrenContract;
  readonly state: MachineChildStateContract;
  readonly sources: MachineSourceWorkContract;
  readonly publication: MachineOutputPublication;
  /** Null until the machine has read its saved key. */
  readonly machine_credential: () => string | null;
  readonly supports_agent_turns?: () => boolean;
  /** The home decodes `NativeTimersReported` and the timer mark on an agent-started turn. */
  readonly supports_native_timers?: () => boolean;
  readonly confirm_agent_turn?: (
    submission_id: string,
    signal: AbortSignal,
  ) => Promise<import('../../wire.generated.ts').AcceptanceReceipt | null>;
}
export interface MachineRunnerEventsContract {
  event_sink(reference: ChildReference): BackendEventSink;
  report_event(
    reference: ChildReference,
    turn: TurnToken | null,
    event: BackendEventValue,
  ): Promise<void>;
}
export interface MachineRunnerOptions {
  readonly simulators?: Pick<SimulatorClones, 'cleanup'>;
  readonly incarnation: string;
  readonly native: Omit<
    MachineNativeChildrenOptions,
    | 'event_sink'
    | 'workspace_lock'
    | 'workspace_git'
    | 'register_workspace'
    | 'report_worker_setup'
    | 'worker_cleanup'
    | 'finish_stop'
  >;
  readonly workspace_git: NonNullable<WorkspaceOptions['git_execution']>;
  readonly register_workspace: (
    child: ChildReference,
    workspace: WorkspaceIdentity,
  ) => Promise<void>;
  /** Tell the home server which Worker setup step this child's start is in. */
  readonly report_worker_setup: (
    child: ChildReference,
    step: WorkerSetupReport['step'],
  ) => Promise<void>;
  /** The files that still go to the home. After a move, it takes none from this machine. */
  readonly ticket_files_unsent?: (ticket_id: string) => Promise<MoveFilesAnswer>;
  /** Lists and sends a home whose agent moves away. */
  readonly home_departures?: Pick<HomeDepartures, 'answer'>;
  /** What only this machine has. A removal would lose it. */
  readonly kept_work?: () => Promise<KeptWork>;
  /** What GitHub has of a Ticket. Null when nobody can say. */
  readonly pull_requests?: (ticket_id: string) => Promise<TicketPullRequest[] | null>;
  readonly check_workspace: (state: WorkspaceState) => Promise<boolean>;
  readonly retire_workspace: (
    state: WorkspaceState,
    workspace: WorkspaceIdentity,
  ) => Promise<boolean>;
  readonly cleanup: CleanupReconciliationDependencies;
  /** Command runs own their processes through the invocation's child owner. */
  readonly child_processes: OwnedChildProcesses;
  readonly journal: MachineCommandDependencies['journal'];
  readonly outbox: OutboxStore;
  readonly machine_credential: MachineEventsDependencies['machine_credential'];
  readonly supports_agent_turns?: MachineEventsDependencies['supports_agent_turns'];
  readonly supports_native_timers?: MachineEventsDependencies['supports_native_timers'];
  readonly confirm_agent_turn?: MachineEventsDependencies['confirm_agent_turn'];
  readonly inputs: MachineCommandDependencies['inputs'];
  readonly now_ms: MachineCommandDependencies['now_ms'];
}
export interface MachineRunnerContract
  extends
    MailboxRunner,
    MachineMaintenanceContract,
    MachineRunnerEventsContract,
    MachineRunnerLifetimeContract {
  readonly native_children: MachineNativeChildrenContract;
  cleanup_workspaces(states: readonly WorkspaceState[], now: number): Promise<void>;
  readonly cleanup_uncertainties: WorkerCleanupUncertainty[];
  can_still_use_account(program: string, account_id: string): boolean;
  readonly legacy_cleanup_notice: string | null;
  /** The host calls this again and again. Only cleanups that are due do any work. */
  repeat_open_cleanups(): Promise<void>;
  refresh_worker_cleanup(options?: {
    ticket_id?: string;
    revoke_pending?: boolean;
  }): Promise<import('../cleanup_contracts.ts').ExecutorCleanupSnapshot>;
  /** Unjournaled exact stop with durable FIFO publication before custody release.
   * Concurrent calls for the same source join its settled outcome or receive a refusal.
   * Publication failures can retry the same ID. Permanent runner shutdown refuses new calls. */
  stop_and_publish(command: ChildCommand): Promise<CommandOutcome>;
  seal_admission(): void;
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild;
  withdraw(command_id: string): boolean;
  source_work<T>(
    reference: ChildReference,
    work: () => Promise<T>,
    options?: { final_event?: boolean },
  ): Promise<T>;
}
