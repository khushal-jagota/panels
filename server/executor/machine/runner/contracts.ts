/** Retained native custody. Command outcomes and event retirement stay with the runner. */
import type { MachineGitHubAccess } from '../../../github/relay/machine_access.ts';
import type { HomeList, WorkerSetupReport } from '../../wire.generated.ts';
import type { AccountSkillHome } from '../skills/legacy_server_links.ts';
import type {
  BackendChild,
  BackendChildFactory,
  BackendEventSink,
  SessionNotice,
} from '../../../conversation/backends/contracts.ts';
import type { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type {
  ChildReference,
  ConversationBackendKey,
  StartRun,
  TurnToken,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { FilesService } from '../files.ts';
import type { TicketMove } from '../transport/ticket_file_arrival.ts';
import type { MachineSkillsPublisher } from '../skills/index.ts';
import type { FifoLock } from '../../../conversation/runtime/state.ts';
import type { WorkspaceIdentity, WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import type { BackendLaunchGuard, LaunchLease } from './backend_launch_guard.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
export interface StartNotice {
  readonly text: string;
  readonly clear: () => void | Promise<void>;
}
/** `delivered` clears these parts only. A part can join while a message with the others is out. */
export interface WaitingNotice extends SessionNotice {
  readonly parts: readonly StartNotice[];
}
export interface MachineRunningChild {
  readonly reference: ChildReference;
  readonly capability: string;
  readonly native: BackendChild;
  readonly owner: MachineChildOwner;
  readonly launch_input: StartRun;
  readonly localized_start: ResolvedConversationStart;
  readonly workspace: WorkspaceIdentity | null;
  readonly manager_frame_written: boolean;
  readonly lock: FifoLock;
  notice?: WaitingNotice;
  active_turn: TurnToken | null;
  /** Turn controls join activation, except named-turn steers. Retirement cancels before source join. */
  pending_agent_turn: { promise: Promise<TurnToken | null>; cancelled: AbortController } | null;
  readonly open_tool_calls: Set<string>;
  readonly background_task_ids: Set<string>;
  /** What the child runs, so that an older home's partial change on the wire can be read. */
  model: string | null;
  reasoning_effort: string | null;
  asks_first: boolean;
}
export class MachineChildAdmissionRefused extends Error {}
export class MachinePermissionDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MachinePermissionDenied';
  }
}
export interface MachineNativeChildrenOptions {
  readonly staff_command?: boolean;
  readonly backend_launch_guard?: BackendLaunchGuard;
  readonly on_backend_launch?: (backend: string) => void;
  readonly report_failure?: import('../../../failure_records/contracts.ts').ReportFailure;
  readonly paths: ExecutorPaths;
  readonly workspace_home: string;
  readonly workspace_lock: FifoLock;
  readonly workspace_git: NonNullable<WorkspaceOptions['git_execution']>;
  /** `git` and `gh` of an agent reach GitHub through this. */
  readonly github?: Pick<MachineGitHubAccess, 'environment_for' | 'forget'>;
  readonly register_workspace: (
    child: ChildReference,
    workspace: WorkspaceIdentity,
  ) => Promise<void>;
  readonly report_worker_setup: (
    child: ChildReference,
    step: WorkerSetupReport['step'],
  ) => Promise<void>;
  /** Ends when a moved Ticket's folder holds the files that the home serves. The home's note about
   * the move waits there for the first Worker that starts. */
  readonly bring_ticket_files?: (
    ticket_id: string,
    move: TicketMove,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Ends when the moved home of a Manager or of The Boss is in `folder`. */
  readonly bring_home?: (
    owner_id: string,
    folder: string,
    list: HomeList,
    move: TicketMove,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly factory: (start: ResolvedConversationStart, launch?: LaunchLease) => BackendChildFactory;
  readonly native_skill_home: (
    backend: ConversationBackendKey,
    account_id?: string,
  ) => AccountSkillHome;
  readonly event_sink: (reference: ChildReference) => BackendEventSink;
  readonly message_files: ConversationMessageFiles;
  readonly files: Pick<FilesService, 'open_directory' | 'close_directory'>;
  /** This owner closes publication before it joins native starts during shutdown. */
  readonly skill_transfer?: import('../skills/transfer.ts').SkillTransfer;
  readonly skills: Pick<
    MachineSkillsPublisher,
    'install_native_skill_snapshot' | 'stop' | 'settled'
  >;
  /** The servers of the person that a run must not use. */
  readonly old_copies?: Pick<
    import('../connections/old_copies.ts').OldCopies,
    'off_for' | 'started'
  >;
  readonly worker_cleanup: {
    refresh(ticket_id: string): Promise<void>;
    uncertainty(ticket_id: string): string | undefined;
  };
  /** True once the system accepted the kill of this child's processes. */
  readonly kill_accepted?: (child_id: string) => boolean;
  /** Tells the home that a child is stopped, although the home sent no stop. */
  readonly finish_stop: (child: ChildReference) => void;
  readonly on_failure: (error: Error) => void;
}
export interface MachineNativeChildrenContract {
  readonly admission_stopped: boolean;
  /** Under the child lock, invoking commits admission before native.start, or before the
   * thread request if the transport starts during checkout. Withdrawal can refuse until then. */
  start(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild>;
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild;
  get(child_id: string): MachineRunningChild | null;
  retained_children(): readonly MachineRunningChild[];
  uses_account(program: string, account_id: string): boolean;
  is_retiring(child_id: string): boolean;
  tell_worker(ticket_id: string, words: string): Promise<void>;
  /** Fence new native work first. The command owner joins its commands/source work separately. */
  begin_retirement(reference: ChildReference, ends_work?: boolean): void;
  /** Each command invokes its withdrawal callback before native.stop or a retained stop join. */
  stop_child(reference: ChildReference, invoking: () => void): Promise<void>;
  /** Ends a process whose open call holds the child lock. It answers like `stop_child`. */
  stop_before_calls(reference: ChildReference): Promise<void>;
  /** Maintenance stops before command locks. Failure propagates without sealing this owner. */
  stop_native(reference: ChildReference): Promise<void>;
  /** One row for each process that could not get its kill yet. A non-Ticket owner has an empty Ticket. */
  unkilled_children(): readonly WorkerCleanupUncertainty[];
  /** Called only after the runner's required source work and stop proof settle. */
  retire(reference: ChildReference): void;
  stop(options: StopOptions): Promise<void>;
  /** Current actual close attempt. A failed attempt retains native capabilities for a later stop. */
  settled(): Promise<void>;
}
