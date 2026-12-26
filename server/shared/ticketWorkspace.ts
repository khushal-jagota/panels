import type { ReviewChoices } from '../tickets/logic/review_choices.ts';
import type { LaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { TicketLocale } from '../tickets/contracts.ts';
import type { TicketPresentation } from '../tickets/logic/status_presentation.ts';
import type { WorkerSetup } from './navigation.ts';
import type { ProposalCard } from '../tickets/logic/proposal_parts/contracts.ts';
import type { ManifestStage as WorkflowControlStage } from './workflow.ts';
import type { WorkflowControlsManifest } from './workflow.ts';
import type { CloudView } from './cloud.ts';
import type { Principal } from './identity.ts';

export interface WorkspaceProposal {
  field: string;
  body: string;
  /** Present when the proposal has parts. `body` is then the same proposal as plain text. */
  card?: ProposalCard;
  /** The ID of the message that the User sends from the card. */
  draft?: string;
  proposed_by: string;
  created_at: number;
  proposal_id: number;
}

export interface WorkspaceBlocker {
  ticket_id: string;
  title: string;
  stage: string;
  href: string;
  /** It waits, archived with its Manager. */
  archived: boolean;
}

export interface WorkspaceBlockers {
  blocked_by: Array<WorkspaceBlocker>;
}

export interface WorkspaceFieldSummary {
  byte_count: number;
  revision: string;
}

export interface UnresolvedDecisionFeedback {
  decision_id: string;
  status: 'uncertain' | 'refused' | 'discarded';
  message: string;
  /** The decision the note carries, or null when its record is gone. */
  decision: 'approve' | 'send_back' | null;
  field_label: string | null;
  decided_by: Principal | null;
  decided_by_label: string | null;
}

export type { WorkflowControlStage };

export type {
  WorkflowControlsManifest,
  FieldDefinition as WorkerTypeManifestField,
} from './workflow.ts';

/** What the server decided about a Ticket. Its sidebar row carries the same facts. */
export interface TicketState extends TicketPresentation {
  awaiting_reply: boolean;
  awaiting_answer: boolean;
  worker_setup: WorkerSetup | null;
}

export interface ReviewConversation {
  stage: string;
  reviewer: Principal;
  conversation_id: string;
  created_at: number;
}

export interface ValidWorkspaceTicket
  extends TicketState, Partial<ReviewChoices>, LaunchConfiguration<string, string | null> {
  machine_name?: string | null;
  id: string;
  title: string;
  worker_type: string | null;
  workflow: WorkflowControlsManifest;
  locale: TicketLocale;
  machine_id: string;
  employee_configuration_editable: boolean;
  stage: string;
  ticket_status: string;
  worker_error_reason?: string;
  worker_error_detail?: string;
  /** The cloud computer of the Ticket. Null for any other machine. */
  cloud?: CloudView | null;
  /** Why the Worker waits for GitHub before it starts. */
  github_wait?: string;
  is_backlogged: boolean;
  blocked: boolean;
  blocker_summary: WorkspaceBlockers;
  stage_reviewers?: Record<string, Principal | null>;
  ceiling: string;
  ceiling_holder: Principal;
  manager: Principal;
  deadline: string | null;
  starting_branch: string | null;
  without_memory: boolean;
  slowed_down: readonly string[];
  project_id: string | null;
  project: string | null;
  manager_id: string | null;
  manager_title: string | null;
  /** When its Manager was archived, and this Ticket with it. */
  manager_archived_at: number | null;
  conversation_id: string | null;
  recap: string;
  /** The resource body carries the recap's two times; the plain HTTP answer omits them. */
  recap_updated_at?: number | null;
  recap_stage_changed?: boolean;
  recap_requested_at?: number | null;
  record_sha256: string;
  /** Names `field_values` and the text of the proposal, so that a read can leave them out. */
  text_sha256: string;
  text_unchanged?: true;
  field_values: Record<string, string>;
  field_summaries: Record<string, WorkspaceFieldSummary>;
  field_approvals: Record<string, TicketFieldApproval>;
  /** The note of each proposal that was sent back, with its files as Markdown links, by field. */
  sent_back_notes: Record<string, string>;
  /** The conversations of the agents that reviewed, oldest first. */
  review_conversations: ReviewConversation[];
  unresolved_decision_feedback: Array<UnresolvedDecisionFeedback>;
  pending_proposal: WorkspaceProposal | null;
  created_at: number;
  updated_at: number;
}

export type { Principal };

export interface TicketFieldApproval {
  method: 'explicit_accept' | 'auto_accept' | 'sent_back' | 'failed' | 'unknown';
  principal: Principal | null;
  display_label: string;
  /** The approval of a message. With `said_sent`, only the User said that it went out. */
  outcome?: 'sent' | 'said_sent';
  sent_back?: {
    copies_due?: true;
    /** Files of the proposal or the note that have no copy. */
    files_without_copy?: string[];
  };
}

export interface WorkspaceFieldBody {
  ticket_id: string;
  field: string;
  value: string;
  revision: string;
  /** Both are absent when `value` is all of the result. */
  card?: ProposalCard;
  editable_text?: string;
  /** The HTML that shows live in the result. */
  pages?: { address: string; byte_count: number }[];
  /** The ID of the message that the User sent, or sent back. */
  readonly draft?: string;
}

/** One filing, for its line in a chat. Every link in it opens the file of that filing. */
export interface FiledProposalBody extends Pick<WorkspaceFieldBody, 'card' | 'pages' | 'draft'> {
  value: string;
  /** The waiting proposal, if it is this filing. */
  proposal_id: number | null;
  /** Files that can be different now. The text has no link to them. */
  files_without_copy: string[];
}

export interface BrokenTicketProjection {
  machine_name?: string | null;
  recap: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  id: string;
  title: string;
  worker_type: string;
  stage: string;
  ticket_status: 'errored';
  machine_id: string;
  /** A broken Ticket does not say where it runs. */
  locale?: undefined;
  conversation_id: string | null;
  manager_id: string | null;
  is_backlogged: boolean;
  integrity_error: TicketIntegrityIssue;
}

export interface TicketIntegrityIssue {
  reason: string;
}

export type WorkspaceTicket = ValidWorkspaceTicket | BrokenTicketProjection;
