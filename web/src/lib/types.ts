import type { ReviewChoices } from "../../../server/tickets/logic/review_choices.ts";
import type { LaunchConfiguration } from "../../../server/drivers/core/launch_configuration.ts";
import type { ConversationSignal } from "./conversationSignal";
import type { UnresolvedDecisionFeedback } from "./ticketWorkspace/contracts";
export type AnyRecord = Record<string, any>;

// The served Worker-type manifest response (GET /api/worker-types).
import type { WorkerTypeManifest } from "./lifecycle";
export type { WorkerTypesResponse } from "./lifecycle";

import type { AgentState } from "../../../server/tickets/logic/status_presentation";
export type { AgentState };

// `awaiting_approval` is a proposal the owner holds; `awaiting_agent_approval` is one
// parked on a manager or another Ticket. The server splits them, so the same word
// means the same thing on every screen and no screen has to guess from the status.
export type WorkAttention = {
  awaiting_reply: boolean;
  awaiting_answer: boolean;
  awaiting_approval: boolean;
  awaiting_agent_approval: boolean;
  assigned: boolean;
  agent_state: AgentState;
};

export type ListPageFacts = {
  match_count: number;
  return_count: number;
  limit: number;
  offset: number;
  omitted_before: number;
  omitted_after: number;
  complete: boolean;
  next_offset: number | null;
};

export type ManagerSummary = WorkAttention & {
  settled?: boolean;
  /** Unix seconds, while the Manager is archived. */
  archived_at?: number | null;
  ticket_needs?: Record<string, number>;
  id: string;
  title: string;
  project_id: string | null;
  project: string | null;
  created_at: number;
  updated_at: number;
};

export type ManagerListSummary = ManagerSummary;

export type ManagerSummariesResponse = {
  managers: ManagerListSummary[];
  page: ListPageFacts;
};


export type ManagersResponse = {
  managers: ManagerSummary[];
};

export type ProjectSummary = {
  id: string;
  name: string;
  summary: string;
  folder_path: string | null;
  repository_url: string | null;
  default_branch: string | null;
  repositories: import('../../../server/projects/contracts.ts').ProjectRepository[];
  created_at: number;
  updated_at: number;
};

export type ProjectsResponse = {
  projects: ProjectSummary[];
};

export type TicketFieldValues = Record<string, string>;

export type PendingTicketProposal = {
  field: string;
  body: string;
  /** Present when the proposal has parts. `body` is then the same proposal as plain text. */
  card?: import("../../../server/tickets/logic/proposal_parts/contracts.ts").ProposalCard;
  /** The ID of the message that the User sends from the card. `queries.draftProposal` holds it. */
  draft?: string;
  proposed_by: string;
  created_at: number;
  proposal_id: number;
  /** A command stage's proposal: its run record in the Ticket artifacts. */
  command_run?: { run_record: string; checkout_changed: boolean };
};

import type { Principal } from '../../../server/shared/identity.ts';
export type { Principal };

export type ManagerPrincipal = Principal & { kind: "chief" | "manager" };
export type ManagerChildFilter = "active" | "backlogged" | "done";

export type BlockedByTicket = {
  ticket_id: string;
  title: string;
  stage: string;
  href: string;
  /** It waits, archived with its Manager. */
  archived: boolean;
};

export type BlockerSummary = {
  blocked_by: BlockedByTicket[];
};

export type { StageOwnershipMode, CommandStageDeclaration, WorkerTypeRecordStage, WorkerTypeRecord } from "../../../server/shared/workflow";

export type ManagedSkill = {
  name: string;
  description: string;
  markdown_body: string;
};
export type ManagedSkillPatch = Partial<Pick<ManagedSkill, "description" | "markdown_body">>;
export type ManagedSkillField = keyof ManagedSkillPatch;
export type SkillsHomeResponse = { skills: ManagedSkill[] };

export type WorkerManagementSummary = {
  worker_type: string;
  label: string;
  specialist_skill_name: string;
  launch_defaults: EmployeeConfigurationSnapshot;
};

export type WorkersResponse = {
  workers: WorkerManagementSummary[];
  chief_of_staff: ChiefManagementSettings;
};

/** What the Chief's page reads: the settings, with the recap's times and the Chief's machine. */
export type ChiefPageSettings = Pick<ChiefManagementSettings, "employee_id" | "label" | "recap" | "skill" | "launch_defaults"> & {
  recap_updated_at: number | null;
  recap_requested_at: number | null;
  machine_id: string;
};

export type ChiefManagementSettings = {
  conversation_signal?: ConversationSignal;
  employee_id: string;
  label: string;
  recap: string;
  recap_updated_at: number | null;
  skill: ManagedSkill;
  launch_defaults: EmployeeConfigurationSnapshot;
  conversation_id: string | null;
  needs_me: boolean;
  awaiting_reply: boolean;
  agent_working: boolean;
  latest_turn_ended_sequence: number;
  owner_read_through_sequence: number;
};

export type WorkerManagementSettings = {
  worker_type: string;
  specialist_skill: ManagedSkill;
  launch_defaults: EmployeeConfigurationSnapshot;
  candidate_specialist_skill?: ManagedSkill;
};

export type WorkerManagementDetail = {
  manifest: WorkerTypeManifest;
  settings: WorkerManagementSettings;
};

export type TicketConversationHistoryEntry = {
  conversation_id: string;
  created_at: number;
};

/** Backend TicketFieldApproval projection. display_label uses the readable actor title. */
export type TicketFieldApproval = {
  method: "explicit_accept" | "auto_accept" | "sent_back" | "failed" | "unknown";
  principal: Principal | null;
  display_label: string;
  /** The approval of a message. With `said_sent`, only the User said that it went out. */
  outcome?: "sent" | "said_sent";
  sent_back?: { copies_due?: true; files_without_copy?: string[] };
};

export type TicketDetail = Partial<ReviewChoices> & EmployeeConfigurationSnapshot & {
  /** Missing in an older decoded body means unobserved, never compatible. */
  machine_id?: string;
  machine_name?: string | null;
  locale?: import("./ticketMachines").TicketLocale;
  conversation_signal?: ConversationSignal;
  is_backlogged?: boolean;
  record_sha256?: string;
  manager?: Principal;
  id: string;
  title: string;
  worker_type: string | null;
  workflow?: import("./lifecycle").WorkflowManifest;
  employee_configuration_editable: boolean;
  stage: string;
  stage_reviewers?: Record<string,Principal|null>;
  ceiling: string;
  ceiling_holder: Principal;
  deadline?: string | null;
  starting_branch?: string | null;
  without_memory?: boolean;
  slowed_down?: readonly string[];
  project_id?: string | null;
  project?: string | null;
  manager_id?: string | null;
  manager_title: string | null;
  /** When its Manager was archived, and this Ticket with it. */
  manager_archived_at?: number | null;
  ticket_status?: string;
  conversation_id: string | null;
  conversation_history?: TicketConversationHistoryEntry[];
  /** Oldest first. */
  review_conversations?: import("../../../server/shared/ticketWorkspace").ReviewConversation[];
  blocked?: boolean;
  blocker_summary?: BlockerSummary;
  recap?: string | null;
  recap_updated_at?: number | null;
  recap_stage_changed?: boolean;
  recap_requested_at?: number | null;
  field_values: TicketFieldValues;
  field_approvals?: Record<string, TicketFieldApproval>;
  sent_back_notes?: Record<string, string>;
  pending_proposal: PendingTicketProposal | null;
  unresolved_decision_feedback?: UnresolvedDecisionFeedback[];
  worker_error_reason?: string;
  worker_error_detail?: string;
  /** Why the Worker waits for GitHub before it starts. */
  github_wait?: string;
  awaiting_reply?: boolean;
  awaiting_answer?: boolean;
  awaiting_approval?: boolean;
  awaiting_agent_approval?: boolean;
  assigned?: boolean;
  agent_state?: AgentState;
  worker_setup?: import("./navigation/contracts").WorkerSetup | null;
};

export type EmployeeConfigurationSnapshot = LaunchConfiguration<string, string | null> & {
  /** Null: nobody chose an account, so the default runs. Absent: the owner has none, as a Worker type. */
  employee_account_id?: string | null;
};

export type TicketDeletionResponse = {
  ok: true;
  ticket_id: string;
  title: string;
  manager_ids: string[];
  linked_ticket_ids: string[];
};

export type ManagerWorkspaceTicket = WorkAttention & {
  /** Where the server placed the Ticket. */
  group: import("../../../server/tickets/logic/status_presentation").TicketGroup;
  machine_id?: string;
  machine_name?: string | null;
  locale?: import("./ticketMachines").TicketLocale;
  conversation_signal?: ConversationSignal;
  is_backlogged: boolean;
  conversation_id?: string | null;
  id: string;
  title: string;
  recap: string;
  recap_preview: string;
  stage: string;
  activity_at: number;
  ticket_status: string;
  has_pending_proposal: boolean;
  gating_field: string | null;
  blocked: boolean;
  worker_type: string | null;
  stage_label?: string;
};

export type ManagerWorkspace = ManagerSummary & {
  previous_manager_id?: string;
  conversation_signal?: ConversationSignal;
  recap: string;
  manager: {
    agent_key: string;
    conversation_id: string | null;
    launch_configuration: EmployeeConfigurationSnapshot;
  };
  tickets: ManagerWorkspaceTicket[];
  artifacts: ManagerArtifact[];
  conversation_history: TicketConversationHistoryEntry[];
};

// A folder of files is one artifact. `opens` is the file a reader gets when they pick it:
// the file itself, or the index of a folder that has one. A folder with no index opens
// nothing of its own and carries what is directly inside it instead.
export type ManagerArtifact = {
  name: string;
  opens: string | null;
  modified_at: number;
  children: ManagerArtifact[];
};

export type {
  ReviewProposalItem, NavigationReviewProposalItem, ReviewMessageItem, ReviewAskItem,
  ReviewTicketItem, NavigationReviewTicketItem, NavigationReviewClaimsItem, NavigationReviewItem, ReviewItem,
} from "./navigation/contracts";

// A Manager's own identity and its manager's conversation. No card answers for
// the Item's own worker, so the mark on an Item title comes from here.
export type BoardManager = {
  updated_at: number;
  conversation_signal?: ConversationSignal;
  settled?: boolean;
  /** Unix seconds, while the Manager is archived. */
  archived_at?: number | null;
  project_id?: string | null;
  project?: string | null;
  id: string;
  title: string;
  recap: string;
  recap_preview: string;
  tickets: ManagerWorkspaceTicket[];
  created_at: number;
  conversation_id: string | null;
  awaiting_reply: boolean;
  awaiting_answer: boolean;
  awaiting_approval: boolean;
  awaiting_agent_approval: boolean;
  assigned: boolean;
  agent_state: AgentState;
};

export type BoardCard = WorkAttention & {
  group: import("../../../server/tickets/logic/status_presentation").TicketGroup;
  machine_id?: string;
  machine_name?: string | null;
  locale?: import("./ticketMachines").TicketLocale;
  is_backlogged?: boolean;
  conversation_signal?: ConversationSignal;
  manager?: Principal;
  id: string;
  title: string;
  recap: string;
  recap_preview: string;
  deadline: string | null;
  project_id: string | null;
  project: string | null;
  group_project_id: string | null;
  group_project: string | null;
  activity_at: number;
  has_pending_proposal: boolean;
  ticket_status: string;
  worker_type: string | null;
  employee_backend: string;
  stage: string;
  stage_label: string;
  gating_field: string | null;
  gating_field_label: string | null;
  is_done: boolean;
  blocked: boolean;
  conversation_id: string | null;
  manager_id: string | null;
  manager_title: string | null;
};

export type NotificationTypeSetting = {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
};

export type NotificationSubjectSettings = {
  key: string;
  label: string;
  types: NotificationTypeSetting[];
};

export type NotificationSettingsResponse = {
  subjects: NotificationSubjectSettings[];
  vapid_public_key: string;
  iphone_push: 'direct' | 'service' | 'off';
};

// One row names one durable unread conversation, independent of settlement.
export type WorkspaceMessageConversation = {
  machine_id?: string;
  machine_name?: string | null;
  locale?: import("./ticketMachines").TicketLocale;
  conversationSignal?: Partial<ConversationSignal>;
  kind: "chief" | "manager" | "ticket";
  id: string;
  title: string;
  conversationId: string;
  parentId: string | null;
  parentTitle: string | null;
  settled: boolean;
};

/** Exact detail-only reply, independent of shared navigation facts. */
export type ManagerWorkspaceContent = Pick<ManagerWorkspace, "recap"> & {
  id?: string;
  previous_manager_id?: string;
  recap_updated_at: number | null;
  recap_requested_at: number | null;
  machine_id: string;
  cloud?: import("../../../server/shared/cloud").CloudView | null;
};
