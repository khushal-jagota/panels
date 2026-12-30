import type {
  ChildCommand,
  CommandOutcome,
  CommandOutcomeReply,
  ModelListRequest,
} from '../../wire.generated.ts';
import type { AsyncCommandJournal, CanonicalReader } from '../storage/journal_contracts.ts';
import type { MachineCommandRuns } from '../../../command_runs/machine.ts';
import { DeliveryCancelled } from '../../../conversation/backends/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
export class MailboxRunCancelled extends DeliveryCancelled {
  readonly stop_options: StopOptions;
  constructor(options: StopOptions) {
    super('Mac mailbox stopped.');
    this.stop_options = options;
  }
}
export interface MailboxRunner {
  readonly admission_stopped: boolean;
  /** Runs Ticket commands. A runner without it refuses them. */
  readonly command_runs?: MachineCommandRuns;
  inspect_work_move?(
    request: import('../../wire.generated.ts').WorkMoveSourceRequest,
  ): Promise<import('../../wire.generated.ts').WorkMoveSourceResult>;
  /** Gets the further repositories of a Ticket, or reads what its checkouts and GitHub have. */
  ticket_code?(
    request: import('../../wire.generated.ts').TicketCodeRequest,
    signal: AbortSignal,
  ): Promise<import('../../wire.generated.ts').TicketCodeResult>;
  /** Cancel only this waiter, never the runner's planned-replay gate. */
  planned_replay_finished(signal: AbortSignal): Promise<void>;
  /** Abort stops owned native work and joins its actual custody, not only this waiter.
   * MailboxRunCancelled supplies the host's original absolute shutdown deadline. */
  run(command: ChildCommand, signal: AbortSignal): Promise<CommandOutcome>;
  publish_owed_outputs(command: CanonicalReader, result: CanonicalReader): Promise<void>;
}
export interface CanonicalCatalogResult {
  readonly failure_reason?: string;
  open(): Promise<CanonicalReader>;
  /** A failed close remains retained by the catalog owner until its actual cleanup. */
  close(): Promise<void>;
}
export interface MailboxCatalog {
  backend_result?(
    command_id: string,
    request: import('../../wire.generated.ts').BackendRequest,
  ): Promise<CanonicalCatalogResult>;
  read_result(command_id: string, request: ModelListRequest): Promise<CanonicalCatalogResult>;
}
export interface MailboxClient {
  /** Own the actual request until settlement and enforce the poll response body cap. */
  poll_commands(after: number, hold_seconds: number, signal: AbortSignal): Promise<Uint8Array>;
  /** Refuse an oversized first report using byte_count. Never truncate it. */
  report_outcomes(body: CanonicalReader, signal: AbortSignal): Promise<CommandOutcomeReply>;
}
export interface MailboxPreviews {
  register(
    request: import('../../wire.generated.ts').PreviewRequest,
  ): Promise<import('../../wire.generated.ts').PreviewResult>;
}
/** Messages and contacts of this Mac, for the memory of the home. */
export interface MailboxMacSources {
  answer(
    request: import('../../wire.generated.ts').MacSourcesRequest,
  ): Promise<import('../../wire.generated.ts').MacSourcesResult>;
}
export interface QueueDependencies {
  readonly report_failure?: import('../../../failure_records/contracts.ts').ReportFailure;
  runner: MailboxRunner;
  catalog: MailboxCatalog;
  previews?: MailboxPreviews;
  discover_skills?: (
    request: import('../../wire.generated.ts').DiscoveryRequest,
  ) => Promise<import('../../wire.generated.ts').DiscoveryResult>;
  mac_sources?: MailboxMacSources;
  journal: AsyncCommandJournal;
  result_finished(): void;
  on_failure(error: Error): void;
}
export interface ReporterDependencies {
  client: MailboxClient;
  journal: AsyncCommandJournal;
  on_failure(error: Error): void;
}
interface MirrorWarmup {
  warm_repository?(url: string, signal: AbortSignal): Promise<void>;
}
interface PollDisconnect {
  on_disconnect?(): void;
}
export interface PollDependencies extends ReporterDependencies, MirrorWarmup, PollDisconnect {
  runner: MailboxRunner;
  incarnation: string;
  result_finished(): void;
}
export interface MailboxDependencies
  extends Omit<QueueDependencies, 'result_finished'>, MirrorWarmup, PollDisconnect {
  client: MailboxClient;
  incarnation: string;
}
