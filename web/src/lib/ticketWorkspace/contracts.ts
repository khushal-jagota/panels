import type { ReviewChoices } from "../../../../server/tickets/logic/review_choices.ts";
// Maintained by hand. It mirrors server/tickets/contracts.ts.
import type { LaunchConfiguration } from "../../../../server/drivers/core/launch_configuration.ts";
import type { TicketLocale } from "../../../../server/tickets/contracts.ts";
import type { TicketPresentation } from "../../../../server/tickets/logic/status_presentation.ts";
import type { WorkerSetup } from "../navigation/contracts.ts";
import type { ProposalCard } from "../../../../server/tickets/logic/proposal_parts/contracts.ts";

export interface WorkspaceProposal {
  field: string;
  body: string;
  /** Present when the proposal has parts. `body` is then the same proposal as plain text. */
  card?: ProposalCard;
  proposed_by: string;
  created_at: number;
  proposal_id: number;
}

export interface WorkspaceBlocker {
  ticket_id: string;
  title: string;
  stage: string;
  href: string;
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
  status: "uncertain" | "refused" | "discarded";
  message: string;
  /** The decision the note carries, or null when its record is gone. */
  decision: "approve" | "send_back" | null;
  field_label: string | null;
  decided_by: Principal | null;
  decided_by_label: string | null;
}

export interface WorkflowControlStage {
  id: string;
  label: string;
  gating_field: string | null;
  is_terminal: boolean;
  ownership_mode: "worker" | "user" | "command" | null;
}

export interface WorkflowControlsManifest {
  worker_type: string | null;
  label: string;
  stages: Array<WorkflowControlStage>;
  fields: Array<WorkerTypeManifestField>;
  advance: Record<string, string>;
  ceiling_range: Array<string>;
  default_ceiling: string;
  worker_profile_id: string | null;
}

export interface WorkerTypeManifestField {
  id: string;
  label: string;
}

/** What the server decided about a Ticket. Its sidebar row carries the same facts. */
export interface TicketState extends TicketPresentation {
  awaiting_reply: boolean;
  awaiting_answer: boolean;
  worker_setup: WorkerSetup | null;
}

export interface ValidWorkspaceTicket extends TicketState, Partial<ReviewChoices>, LaunchConfiguration<string, string | null> {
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
  is_backlogged: boolean;
  blocked: boolean;
  blocker_summary: WorkspaceBlockers;
  stage_reviewers?: Record<string,Principal|null>;
  ceiling: string;
  ceiling_holder: Principal;
  manager: Principal;
  deadline: string | null;
  starting_branch: string | null;
  project_id: string | null;
  project: string | null;
  manager_id: string | null;
  manager_title: string | null;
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
  unresolved_decision_feedback: Array<UnresolvedDecisionFeedback>;
  pending_proposal: WorkspaceProposal | null;
  created_at: number;
  updated_at: number;
}

export interface Principal {
  kind: "owner" | "chief" | "manager" | "ticket" | "unidentified";
  id: string;
}

export interface TicketFieldApproval {
  method: "explicit_accept" | "auto_accept" | "unknown";
  principal: Principal | null;
  display_label: string;
}

export interface WorkspaceFieldBody {
  ticket_id: string;
  field: string;
  value: string;
  revision: string;
  /** Both are present when the result has parts. */
  card?: ProposalCard;
  editable_text?: string;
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
  ticket_status: "errored";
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
