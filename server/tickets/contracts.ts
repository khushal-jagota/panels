import type { Writers } from '../agent_access/contracts.ts';
import type { KeptCloudWork } from '../shared/cloud.ts';
import { NEED_BY_GROUP } from './logic/status_presentation.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReviewerKind } from '../shared/identity.ts';
import type { NumericJSON } from '../core/http/numeric_json.ts';
import type { AccountLaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { TicketWorkflowDefinition, StageOwnershipMode } from '../worker_types/contracts.ts';
export type { StageOwnershipMode };
export const TITLE_MAX_CHARS = 200;
export class StoredTicketIntegrityError extends PlannerError {
  constructor(ticket_id: string, reason: string) {
    super('validation', 'Ticket integrity failure', { ticket_id, reason });
  }
}
export type ProposalId = number | bigint;
export type DecisionHolder = Principal & { kind: ReviewerKind };
export type StageReviewers = Record<string, Principal | null>;
export interface DecisionCommand {
  expected_stage_reviewers?: StageReviewers;
  decision: 'approve' | 'send_back';
  field: string;
  proposal_id: ProposalId;
  kickoff_title?: string;
  message?: string | null;
  next_ceiling?: string | null;
  next_holder?: DecisionHolder | null;
  attachments?: readonly Record<string, unknown>[];
}
export interface DecisionTransition {
  stage: string;
  ceiling: string;
  ceiling_holder: DecisionHolder;
  ticket_status: TicketStatus;
  proposal_id: number;
}
export interface DecisionReceipt {
  operation_id: string;
  ticket_id: string;
  decision: DecisionCommand['decision'];
  message?: string;
  field: string;
  proposal_id: ProposalId;
  outcome: 'applied' | 'refused';
  transition: DecisionTransition | null;
  error: { code: string; message: string; detail: Record<string, unknown> } | null;
  created_at: number;
}
export interface DecisionOperationResponse {
  receipt_contract: 1;
  receipt: NumericJSON<DecisionReceipt> | null;
}
export type NextCeiling = string;
export type TicketLocale = 'vps' | 'external';
/**
 * A Step Attempt is one try at the work of a Ticket's stage. Each entry into a stage opens one.
 * queued: the work is due. active: its opener went out and the Worker owns the step. waiting: a
 * paired stage's opener ran and the stage waits for the people in it. errored: the try failed and
 * needs a restart. closed: over. A Ticket has at most one attempt that is not closed.
 */
export type StepAttemptState = 'queued' | 'active' | 'waiting' | 'errored' | 'closed';
export interface StepAttempt {
  attempt_id: number;
  stage: string;
  state: Exclude<StepAttemptState, 'closed'>;
  error_reason: string | null;
  error_detail?: string | null;
}
export type TicketStatus = 'empty' | 'blocked' | 'agent_owned' | 'awaiting_approval' | 'errored';
/** What a Ticket needs next, and from whom. The order is the list sort order. */
export const TICKET_NEEDS = Object.values(NEED_BY_GROUP);
export type TicketNeed = (typeof TICKET_NEEDS)[number];
export const TICKET_LIST_SCOPES = ['live', 'backlog', 'done', 'all'] as const;
export type TicketListScope = (typeof TICKET_LIST_SCOPES)[number];
export type TicketApprovalMethod =
  'explicit_accept' | 'auto_accept' | 'sent_back' | 'failed' | 'unknown';
/** What a sent back proposal keeps beside its text. */
export interface SentBackProposal {
  /** The decision, with its note. */
  operation_id: string;
  /** The copies of its files are not made yet. The next round waits for them. */
  copies_due?: true;
  /** Files that the proposal links to and that have no copy. */
  files_without_copy?: string[];
  /** The address of each copy, by the path that the proposal links to. */
  copies?: Record<string, string>;
  /** The files that came with the note. */
  note_files?: SentBackNoteFile[];
}
export interface SentBackNoteFile {
  address: string;
  name: string;
  media_type: string;
  byte_count: number;
}
export interface TicketFieldApproval {
  method: TicketApprovalMethod;
  principal: Principal | null;
  display_label: string;
  /** Present when the method is `sent_back`. */
  sent_back?: SentBackProposal;
}
export type TicketFieldValues = Record<string, string>;
export type TicketFieldApprovals = Record<string, TicketFieldApproval>;
export interface PendingTicketProposal {
  field: string;
  body: string;
  proposed_by: string;
  created_at: number;
  /** A command stage's proposal: its run record, and whether the checkout changed during it. */
  command_run?: ProposalCommandRun;
}
export interface ProposalCommandRun {
  /** Relative to the Ticket's artifacts folder. */
  run_record: string;
  checkout_changed: boolean;
}
export type EmployeeLaunchConfiguration = AccountLaunchConfiguration<string, string | null>;
export interface ResolvedTicketCreationContext {
  machine_id: string;
  locale: TicketLocale;
  launch_configuration: EmployeeLaunchConfiguration;
  project_id: string | null;
}
export interface Ticket extends EmployeeLaunchConfiguration {
  id: string;
  title: string;
  worker_type: string | null;
  workflow: TicketWorkflowDefinition;
  stage: string;
  deadline: string | null;
  starting_branch: string | null;
  project_id: string | null;
  project_name: string | null;
  /** A row in `managers`: The Boss or a Manager. */
  manager_id: string;
  manager_title: string | null;
  recap: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  stage_reviewers: StageReviewers;
  ceiling: string;
  ceiling_holder: Principal;
  ticket_status: TicketStatus;
  step_attempt: StepAttempt | null;
  conversation_id: string | null;
  field_values: TicketFieldValues;
  field_approvals: TicketFieldApprovals;
  pending_proposal: PendingTicketProposal | null;
  created_at: number;
  updated_at: number;
  locale: TicketLocale;
  machine_id: string;
  is_backlogged: boolean;
  /** Unix seconds, while the Manager of the Ticket is archived. */
  manager_archived_at: number | null;
  /** The Worker cannot look things up in the memory. The memory still learns from the Ticket. */
  without_memory: boolean;
  /** What held the Worker up, once the memory read the finished Ticket. */
  slowed_down: readonly string[];
  proposal_id: number;
}
/** One of the further repositories of a Ticket. Its checkout has its name, beside `worktree`. */
export interface TicketRepository {
  name: string;
  repository_url: string;
  default_branch: string | null;
  /** What the last machine had on origin when the Ticket left it. */
  published_branch: string | null;
  published_revision: string | null;
}
/** A file that a Worker sent with its proposal, before Regular Staff keeps a copy. */
export interface SentFile {
  readonly media_type: string;
  readonly byte_count: number;
  text(): string;
  /** The agents whose file the path names. */
  writers(): Writers;
  /** Keep a copy under this ID, which its row then names. */
  keep(stored_file_id: string, name: string): void;
}
/**
 * By the path that the text gives, for example `artifacts/screen.png`. Null when the command looked
 * for the file and did not find it.
 */
export type SentFiles = ReadonlyMap<string, SentFile | null>;
export interface TicketEdit {
  /** Stages that the Ticket has not reached: new ones as their author wrote them, and ids to remove. */
  add_stages?: readonly unknown[];
  remove_stages?: readonly string[];
  stage_reviewers?: StageReviewers;
  expected_stage_reviewers?: StageReviewers;
  title?: string;
  deadline?: string | null;
  starting_branch?: string | null;
  project_id?: string | null;
  manager_id?: string | null;
  manager?: Principal;
  recap?: string;
  field_values?: TicketFieldValues;
  replaced_field_values?: TicketFieldValues;
  /** The same for a settled result with parts. The text does not hold its HTML parts. */
  filed_texts?: TicketFieldValues;
  replaced_filed_texts?: TicketFieldValues;
  ceiling?: string;
  ceiling_holder?: Principal;
  /** What the User asks the new Reviewer of the waiting proposal to check. */
  review_note?: string;
  without_memory?: boolean;
}
export interface TicketDeletionPreview {
  title: string;
  manager_id: string | null;
  blocks: { id: string; title: string }[];
  stop_required: boolean;
  /** The work that only its cloud computer has. Null for a Ticket without one. */
  cloud: KeptCloudWork | null;
  confirmation: string;
}
export interface TicketDeletion {
  ticket_id: string;
  title: string;
  manager_ids: string[];
  linked_ticket_ids: string[];
}
export interface TicketListFilters {
  manager: Principal | null;
  scope: TicketListScope;
  machine_id: string | null;
  unblocked: boolean;
  needs: readonly TicketNeed[];
  stages: readonly string[];
  excluded_stages: readonly string[];
  worker_types: readonly string[];
  search: string | null;
}
/** The flag filters the iPhone app and older `panels` CLIs send instead of `scope` and `needs`. */
export interface LegacyTicketListFilters {
  manager: Principal | null;
  ticket_statuses: readonly string[];
  excluded_ticket_statuses: readonly string[];
  is_backlogged: boolean | null;
  include_terminal: boolean;
  active: boolean;
  stages: readonly string[];
  excluded_stages: readonly string[];
  worker_types: readonly string[];
  search: string | null;
}
