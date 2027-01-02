import type { StartAccess } from '../../agent_access/contracts.ts';
import type { QuotedMessage } from '../../message_delivery/data/moved_messages.ts';
import type { ToldStages } from '../record/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { AutomaticStartAdmission } from '../start_admission/index.ts';
/** Process-local state and injected effects for the local conversation core. */
import type { Principal } from '../../core/contracts.ts';
import type {
  DeploymentRecoveryReference,
  NativeMessageOperation,
  NotificationReplySource,
  PromptDeliveryMode,
  PromptDeliveryRefusalReason,
  PromptQueueReason,
  RefusalCode,
} from '../contracts.ts';
import type { BackendEventSink, TurnToken } from '../backends/contracts.ts';
import type { DriverRegistry } from '../../drivers/core/registry.ts';
import type { ConversationLiveTailFrame, StepDecision } from '../events.ts';
import type { MessageContent } from '../message_content.ts';
import type { ConversationMessageFiles } from '../message_files.ts';
import type {
  ConversationRecordStore,
  StoredConversationEvent,
  DeliveredPromptOptions,
} from '../record/contracts.ts';
import type { Deferred } from '../../core/deferred.ts';
import type { SelectionChange } from '../logic/run_choice.ts';
import type { BroughtPages, Talk } from '../../memory/contracts.ts';

export type ConversationPhase = 'idle' | 'starting' | 'running' | 'ending' | 'draining';
export interface Message {
  /** Absent on messages accepted before automatic recovery. */
  readonly retry_lost_answer?: true;
  readonly delivery_retry?: { failures: number; after_ms: number };
  readonly requested_mode?: PromptDeliveryMode;
  readonly content: MessageContent;
  readonly sender_label: string;
  readonly sender: Principal | null;
  readonly recipient: Principal | null;
  readonly sender_message_id: string | null;
  readonly sent_at_unix_milliseconds: number | null;
  readonly accepted_at_unix_milliseconds: number;
  /** Model and effort, with an account only for an explicit choice. Null keeps what runs. */
  readonly selection_change: SelectionChange | null;
  readonly owner_read_through_sequence: number | null;
  readonly acknowledge_owner_on_failure: boolean;
  readonly recovery_references: readonly DeploymentRecoveryReference[];
  readonly recording_receipt: NativeMessageOperation | null;
  readonly record_refusal?: boolean;
  readonly queue_reason: PromptQueueReason;
  readonly system_generated: boolean;
  readonly internal_task_notice?: true;
  /** Regular Staff adds this note at delivery, so a message that goes again does not bring the old one. */
  readonly dispatch_note?: boolean;
  /** The conversation that it left in a move. It waits for the first prompt of the new one. */
  readonly moved_from?: string;
  /** It waited behind a Stop that nobody confirmed. Only a person sends it. */
  readonly stop_unconfirmed?: true;
  /** What the first message of a move quotes, until an agent finished a turn that had it. */
  readonly quoted_messages?: readonly QuotedMessage[];
  readonly told_stages?: ToldStages;
  /** The memory brought this text with so many pages; carried onto its prompt row. */
  readonly memory_pages?: number;
  /** The earlier row this message resends; carried onto its prompt row. */
  readonly reconciles_sequence?: number | null;
  readonly notification_reply?: NotificationReplySource;
  /** The decisions a Worker step opener carries; carried onto its prompt row. */
  readonly step_decisions?: readonly StepDecision[];
}
export interface ReservedTurn {
  handover?: string;
  // A new program can report its session before its start succeeds.
  new_session?: DeliveredPromptOptions['new_session'];
  readonly token: TurnToken;
  readonly resolved: Deferred<void>;
  readonly automatic_compaction: boolean;
  automatic_notice: boolean;
  memory_notice_only: boolean;
  prompt_accepted: boolean;
  prompt_write_attempted: boolean;
  messages: readonly Message[];
  mode: PromptDeliveryMode;
  shutdown_owned: boolean;
  shutdown_fate: import('../contracts.ts').PromptDeliveryFate | null;
}
export interface DeliveryAttempt {
  readonly continuity_failed?: boolean;
  readonly saved_session_missing?: boolean;
  readonly refusal_reason: PromptDeliveryRefusalReason | null;
  readonly refusal_detail: string | null;
  readonly refusal_code?: RefusalCode;
  readonly record_refusal: boolean;
  readonly suppression_reason: string | null;
  readonly composed_content_delivered: boolean;
  readonly messages: readonly Message[];
  readonly automatic_notice: boolean;
  readonly memory_notice_only: boolean;
}
/** Applying a field returns its rollback operation for this synchronous attempt. */
export interface RuntimeMutation {
  /** A refused remote take cancels its predictions before commit publication. */
  readonly active?: boolean;
  apply(): () => void;
}
export type SaveAttempt = <T>(
  conversation_id: string,
  work: () => T,
  mutations: readonly RuntimeMutation[],
) => T;
export interface TrackedSaveRetry {
  set_detail(detail: string): void;
  close(): void;
}
/** Structural slice of the stalls unit's registry. The owner injects its clock. */
export interface SaveWaitRegistry {
  track(
    kind: 'vps_save_retrying' | 'vps_save_failed',
    wait_key: string,
    options: { detail: string; conversation_id?: string | null },
  ): TrackedSaveRetry;
}
export interface ConversationCoreOptions {
  readonly readers?: import('../../database_readers/index.ts').DatabaseReaders;
  /** The server's write gate. A conversation system without a server makes its own. */
  readonly write_admission?: import('../../environments/write_admission.ts').WriteAdmission;
  readonly store: ConversationRecordStore;
  readonly wait_registry?: SaveWaitRegistry;
  readonly backend_registry: DriverRegistry;
  readonly message_files: ConversationMessageFiles;
  readonly publish_event?: (event: StoredConversationEvent) => void;
  readonly publish_frame?: (conversation_id: string, frame: ConversationLiveTailFrame) => void;
  readonly publish_status_changed?: (conversation_id: string) => void;
  /** How this agent program starts now in this conversation. Absent means that it asks. */
  readonly access_at_start?: (program: string, conversation_id: string) => StartAccess;
  /** Can this agent act now without a yes? Absent means no. */
  readonly acts_without_a_yes?: (program: string, conversation_id: string) => boolean;
  /** Whether the owner's Dangerous mode is on now. Absent means off. */
  readonly dangerous_mode?: () => boolean;
  /** What the memory brings for the message that goes now. It reads the talk only if it can. */
  readonly bring_memories?: (read_talk: () => Talk | null) => Promise<BroughtPages | null>;
  readonly emit_change?: () => void;
  readonly save_attempt?: SaveAttempt;
  readonly require_runtime_ownership?: () => void;
  readonly require_signal_current?: () => void;
  readonly on_shutdown?: () => void;
  readonly unix_time_now?: () => number;
  readonly monotonic_now?: () => number;
  readonly idle_child_stop_after_seconds?: number;
  readonly idle_child_sweep_interval_seconds?: number;
  readonly delivery_model_refusal: (
    backend: BackendInstanceId,
    model: string,
    conversation_id: string,
    account_id?: string,
  ) => string | null;
  readonly execution_refusal: (
    conversation_id: string,
  ) => import('../../core/contracts.ts').PlannerError | null;
  readonly on_held_model_change?: (
    conversation_id: string,
    model: string,
    reasoning_effort: string | null,
  ) => void | Promise<void>;
  /** The tool cannot use the model any more. The saved choice of the agent follows. */
  readonly on_model_replaced?: (
    conversation_id: string,
    previous_model: string,
    selection: SelectionChange,
  ) => void;
  readonly remote_recovery?: {
    retire_replaced(
      reference: import('../backends/contracts.ts').ChildReference,
      replaced_by: string,
    ): void | Promise<void>;
    recover(conversation_id: string): Promise<void>;
  };
}

/** Only synchronous persistence effects enter a retry. Provider calls never do. */
export interface DeliveryServices {
  readonly start_admission: AutomaticStartAdmission;
  accept_automatic_start(
    state: import('./state.ts').ConversationState,
    turn: TurnToken,
  ): Promise<void>;
  settle_automatic_ids(
    state: import('./state.ts').ConversationState,
    identities: Iterable<string | null>,
  ): Promise<void>;
  readonly options: ConversationCoreOptions;
  readonly shutting_down: boolean;
  make_sink(state: import('./state.ts').ConversationState): BackendEventSink;
  persist<T>(
    state: import('./state.ts').ConversationState,
    work: () => T,
    mutations?: readonly RuntimeMutation[],
  ): Promise<T>;
  native_operation<T>(operation: () => Promise<T>): Promise<T>;
  retained_run(
    state: import('./state.ts').ConversationState,
  ):
    | (Omit<import('../backends/contracts.ts').RetainedBackendRun, 'turn'> & { turn: TurnToken })
    | null;
  discard_child(
    state: import('./state.ts').ConversationState,
    child: import('../backends/contracts.ts').BackendChild,
  ): void;
  retire_child_for_rebind(
    state: import('./state.ts').ConversationState,
    child: import('../backends/contracts.ts').BackendChild,
  ): Promise<boolean>;
  note_written(
    state: import('./state.ts').ConversationState,
    rows: readonly StoredConversationEvent[],
  ): void;
}
