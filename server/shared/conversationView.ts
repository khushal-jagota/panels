import type { ConversationActivity } from '../conversation/activity.ts';
import type { PromptDeliveryMode, MessageOutcomeRowKind } from './conversation.ts';
import type { PrincipalValue as ViewPrincipal } from './identity.ts';
import type { ConnectionPermission, ToolChoice, ToolEffect } from './connections.ts';

export const VIEW_PROTOCOL_VERSION = 1;
export const VIEW_PROJECTION_VERSION = 9;

export type ConversationViewLens = 'focus' | 'team' | 'full';

export const CONVERSATION_VIEW_LENSES: readonly ConversationViewLens[] = ['focus', 'team', 'full'];

export type ViewRowKind =
  | 'agent_turn_started'
  | 'background_task_started'
  | 'background_task_ended'
  | 'credential_request'
  | 'connection_card'
  | 'prompt'
  | 'prompt_refused'
  | 'prompt_uncertain'
  | 'prompt_discarded'
  | 'agent_message'
  | 'message_to_agent'
  | 'tool_call'
  | 'permission_ask'
  | 'user_input'
  | 'model_changed'
  | 'token_usage'
  | 'context_compacted'
  | 'safety_check_refused'
  | 'command_reply'
  | 'system_notice'
  | 'ticket_created'
  | 'manager_created'
  | 'manager_setup'
  | 'package_drafted'
  | 'proposal_filed'
  | 'proposal_decided'
  | 'turn_ended'
  | 'turn_stopped';

export type AskDeadReason = 'turn_ended' | 'no_ending_recorded';

export interface ViewTextPiece {
  piece: 'text';
  text: string;
}

export interface ViewImagePiece {
  piece: 'image';
  stored_file_id: string;
  caption?: string;
  media_type: string;
  file_name: string | null;
  width?: number;
  height?: number;
}

export interface ViewFilePiece {
  piece: 'file';
  stored_file_id: string;
  caption?: string;
  media_type: string;
  file_name: string;
  byte_count: number;
  width?: number;
  height?: number;
}

export type ViewMessagePiece = ViewTextPiece | ViewImagePiece | ViewFilePiece;

export type { PromptDeliveryMode };

export type { ViewPrincipal };

export interface AgentTurnStartedRowBody {
  kind: 'agent_turn_started';
  reason: string;
}

export interface BackgroundTaskStartedRowBody {
  kind: 'background_task_started';
  task_id: string;
  task_description: string;
  task_status: string | null;
  launches_subagent: boolean;
}

export interface BackgroundTaskEndedRowBody {
  kind: 'background_task_ended';
  task_id: string;
  task_description: string;
  task_status: string;
}

export interface MemoryStep {
  label: string;
  preview: string;
  lines: string[];
  slug?: string;
  ended?: string;
  failed?: boolean;
  running?: boolean;
}
export interface MemoryActivity {
  label: string;
  preview: string;
  running: boolean;
  steps: MemoryStep[];
}

export interface PromptRowBody {
  kind: 'prompt';
  content: Array<ViewMessagePiece>;
  sender_label: string;
  sender: ViewPrincipal | null;
  mode: PromptDeliveryMode;
  sent_at_unix_milliseconds: number;
  worker_step?: ViewWorkerStepOpener;
  /** Regular Staff added this text from the memory, with so many pages. */
  memory_pages?: number;
  memory?: MemoryActivity;
}

export interface ViewWorkerStepOpener {
  decisions: Array<ViewStepDecision>;
  /**
   * Openers recorded before decisions were kept hold their whole text in brief, notes included.
   */
  brief: string;
  brief_attachments: Array<ViewMessagePiece>;
}

export interface ViewStepDecision {
  decision: 'approve' | 'send_back';
  field_label: string;
  decided_by: ViewPrincipal;
  decided_by_label: string;
  note: string | null;
  attachments: Array<ViewMessagePiece>;
  /** Focus shows the owner's decisions that carry a note. Full shows every decision. */
  in_focus: boolean;
}

export type PromptDeliveryRefusalReason =
  | 'no_such_conversation'
  | 'backend_did_not_start'
  | 'model_resolution_failed'
  | 'session_did_not_load'
  | 'write_to_backend_failed'
  | 'attachment_not_supported'
  | 'no_running_turn_to_steer_into'
  | 'backend_cannot_steer'
  | 'command_cannot_join_running_turn'
  | 'remote_steer_not_delivered'
  | 'running_turn_changed_before_steer'
  | 'running_turn_cannot_accept_steer'
  | 'message_cannot_be_steered'
  | 'backend_rejected_steer'
  | 'backend_rejected_prompt'
  | 'stopped_before_delivery';

/** The machine misses the conversation's agent. With `agent_not_installed` it has another one. */
export type RefusalCode = 'agent_not_installed' | 'no_agent_installed';

export interface RefusedPromptRowBody {
  kind: 'prompt_refused';
  content: Array<ViewMessagePiece>;
  sender_label: string;
  sender: ViewPrincipal | null;
  /** What the sender chose. Absent on a refusal saved before this was kept. */
  requested_mode?: PromptDeliveryMode;
  reason: PromptDeliveryRefusalReason;
  refusal_detail: string | null;
  /** Absent when the reason says it all. */
  refusal_code?: RefusalCode;
  /** Present when only a new conversation can continue. A retry cannot succeed. */
  saved_session_missing?: true;
  worker_step?: ViewWorkerStepOpener;
}

export interface UndeliveredPromptRowBody {
  kind: 'prompt_uncertain' | 'prompt_discarded';
  content: Array<ViewMessagePiece>;
  sender_label: string;
  sender: ViewPrincipal | null;
  worker_step?: ViewWorkerStepOpener;
}

export interface AgentMessageRowBody {
  kind: 'agent_message';
  content: Array<ViewMessagePiece>;
  to_owner: boolean;
}

export interface MessageToAgentRowBody {
  kind: 'message_to_agent';
  content: Array<ViewMessagePiece>;
  recipient: ViewPrincipal;
  delivery_failure: string | null;
}

export interface ToolCallRowBody {
  kind: 'tool_call';
  tool_call_id: string;
  title: string;
  tool_kind: string;
  detail: string | null;
  started_detail: string | null;
  capped_detail_sequence: number | null;
  status: 'running' | 'completed' | 'failed';
  launches_subagent: boolean;
}

export interface PermissionAskOption {
  option_id: string;
  label: string;
  option_kind: string;
}

export interface PermissionRowBody {
  kind: 'permission_ask';
  ask_id: string;
  title: string;
  detail: string | null;
  reason?: string | null;
  options: Array<PermissionAskOption>;
  state: 'live' | 'answered' | 'dead';
  dead_reason: AskDeadReason | null;
  answered_option_label: string | null;
  answer_fate: 'saved' | 'applied' | 'unconfirmed';
  answered_by_dangerous_mode?: boolean;
  /** Nobody answered in time, and this agent takes that as a no. */
  answered_by_time_limit?: boolean;
}

export interface UserInputOption {
  label: string;
  description: string;
}

export interface UserInputQuestion {
  question_id: string;
  header: string;
  question: string;
  options: Array<UserInputOption>;
  multi_select: boolean;
  allow_other: boolean;
  /** The answer is words only: the agent cannot take a file with it. */
  text_only?: true;
}

export interface UserInputAnswer {
  question_id: string;
  answers: Array<string>;
  attachments?: Array<ViewImagePiece | ViewFilePiece>;
}

export interface UserInputRowBody {
  kind: 'user_input';
  request_id: string;
  /** Whether a person may decline the whole request. Absent on an older row means no decline. */
  can_decline?: boolean;
  questions: Array<UserInputQuestion>;
  state: 'live' | 'answered' | 'declined' | 'failed' | 'dead';
  dead_reason: AskDeadReason | null;
  answers: Array<UserInputAnswer> | null;
  failure_detail: string | null;
  answer_fate: 'saved' | 'applied' | 'unconfirmed';
}

export interface ModelRowBody {
  kind: 'model_changed';
  model: string | null;
  reasoning_effort: string | null;
}

export interface UsageRowBody {
  kind: 'token_usage';
  input_tokens: number | null;
  output_tokens: number | null;
  cached_input_tokens: number | null;
  cost_usd: number | null;
}

export type ConversationTurnEnding = 'completed' | 'failed' | 'interrupted';

export type AutomaticCompactionResult = 'not_compacted';

export interface TurnEndingRowBody {
  kind: 'turn_ended';
  limited_model?: string;
  ending: ConversationTurnEnding;
  error_summary: string | null;
  automatic_compaction_result: AutomaticCompactionResult | null;
  /** Present when only a new conversation can continue. A retry cannot succeed. */
  saved_session_missing?: true;
}

export interface MarkerRowBody {
  kind: 'context_compacted' | 'turn_stopped';
}

export interface SafetyCheckRefusedRowBody {
  kind: 'safety_check_refused';
  tool_call_id: string;
  tool_name: string;
  reason: string | null;
}

export interface CommandReplyRowBody {
  kind: 'command_reply';
  reply_text: string;
}

export interface TicketCreatedRowBody {
  kind: 'ticket_created';
  ticket_id: string;
  title: string;
}

export interface ManagerCreatedRowBody {
  kind: 'manager_created';
  manager_id: string;
  title: string;
}

export interface ManagerSetupRowBody {
  kind: 'manager_setup';
  manager_id: string;
  title: string;
}
export interface PackageDraftedRowBody {
  kind: 'package_drafted';
  manager_id: string;
  title: string;
}

export interface ProposalFiledRowBody {
  kind: 'proposal_filed';
  ticket_id: string;
  ticket_title: string;
  field_label: string;
  /** Its whole text at the filing. Older events do not have it. */
  text?: string;
}

export interface ProposalDecidedRowBody {
  kind: 'proposal_decided';
  ticket_id: string;
  ticket_title: string;
  field_label: string;
  decision: 'approve' | 'send_back';
}

export interface SystemNoticeRowBody {
  kind: 'system_notice';
  notice_text: string;
}

export interface RequestReplacement {
  credential_id: string;
  name: string;
  revision: number;
}

export type CredentialScheme = 'local';

export interface CredentialReferenceBody {
  scheme: CredentialScheme;
  name: string;
}

export type CredentialRequestAuthKind = 'bearer' | 'header' | 'fields';

export interface RequestField {
  name: string;
  file: boolean;
}

export interface RequestCredential {
  id: string;
  reference: CredentialReferenceBody;
  auth_kind: CredentialRequestAuthKind;
  revision: number;
}

export type RequestDeliveryStatus =
  'pending' | 'started' | 'queued' | 'injected' | 'refused' | 'uncertain' | 'canceled';

export interface RequestDelivery {
  attempt_id: string;
  status: RequestDeliveryStatus;
  refusal_reason: string | null;
}

export interface CredentialRequestRowBody {
  kind: 'credential_request';
  request_id: string;
  name: string;
  provider: string;
  use: string;
  auth_kind: CredentialRequestAuthKind;
  header_name: string | null;
  /** The named values a fields request asks for, in order. Absent or null for bearer and header requests. */
  fields?: RequestField[] | null;
  help: string | null;
  help_url: string | null;
  replacement: RequestReplacement | null;
  state: 'pending' | 'saved' | 'replaced' | 'rejected' | 'reused';
  credential: RequestCredential | null;
  delivery: RequestDelivery | null;
}

export interface ConnectionCardAccount {
  service: string;
  service_name: string;
  account_id: string;
  account_name: string | null;
}
/** What the card asks or tells. */
export type ConnectionCard =
  | {
      type: 'sign_in';
      service: string;
      service_name: string;
      account_id: string | null;
      account_name: string | null;
      reason: string;
    }
  | (ConnectionCardAccount & {
      type: 'action';
      /** Null is a request to the service outside its list of tools. */
      tool: string | null;
      description: string | null;
      effect: ToolEffect;
      /** One `git` or `gh` request can use more tools. `tool` is the one that asks. */
      tools: Array<{ tool: string; effect: ToolEffect }>;
      /** The whole request, as JSON text. */
      input: string;
      /** Who does it after "Allow once". A program of the service is `git` or `gh`. */
      done_by: 'connector' | 'program' | 'agent';
      /** The agent did its one repeat. */
      used: boolean;
      outcome: 'running' | 'done' | 'failed' | 'unknown' | null;
      failure: string | null;
    })
  | (ConnectionCardAccount & {
      type: 'script';
      script_id: string;
      script_name: string;
      script_sha256: string;
    })
  | (ConnectionCardAccount & {
      type: 'permission_change';
      change_id: string;
      before: ConnectionPermission;
      after: ConnectionPermission;
      tools: Array<{ tool: string; before: ToolChoice | null; after: ToolChoice }>;
    })
  | {
      /** A Ticket in the cloud waits for the one setup of cloud computers. */
      type: 'cloud_setup';
      account_id?: string;
      ticket_id: string;
      ticket_title: string;
      /** The agent of the Ticket. Its sign-in is the last step. */
      backend_key: string;
    }
  | {
      /** An agent that asks first wrote something that Regular Staff runs. */
      type: 'command';
      approval_id: string;
      runs: 'command' | 'watch_script' | 'chart_script';
      name: string;
      text: string;
      /** The saved keys that a command gets. */
      secret_names: string[];
      /** Where it runs, if the chat does not say it: a Ticket or a Worker type. */
      place: string | null;
      /** A yes also counts in later Tickets of the agent that wrote it. */
      counts_later: boolean;
      /** The accounts that a watch script asks for. The answer counts for them too. */
      accounts: ConnectionCardAccount[];
    }
  | {
      /** The program of a sub-agent asks before it acts. */
      type: 'subagent_ask';
      /** The event in the conversation of the sub-agent that asked. */
      asked_sequence: number;
      title: string;
      detail: string | null;
      reason: string | null;
    };

/** The sub-agent that a card is for. The chat that shows the card belongs to the agent that asked. */
export interface CardSubagent {
  subagent_id: string;
  /** Its model and its title, as the row of the sub-agent says it. */
  name: string;
}

export interface ConnectionCardPart {
  service_id?: string;
  row?: string;
  v?: string;
  strong?: string;
  text?: string;
  label?: string;
  mono?: boolean;
  code?: string;
  /** The original date with its offset, so a reader in another zone can show it. */
  date?: string;
}

/** The home chooses the words of a card, so that each app says the same. */
export interface ConnectionCardWords {
  parts?: ConnectionCardPart[];
  title: string;
  line: string | null;
  /** What a person sees when the row opens, such as the reason of a failure. */
  detail: string | null;
  /** Null while the card waits. */
  settled: string | null;
  /** What a request is about, such as the subject of a mail. */
  about: string | null;
  /** Who gets it, with each cc and bcc. It starts with "To", or with "Cc" or "Bcc". */
  recipients: string | null;
}
export interface ConnectionCardRowBody {
  kind: 'connection_card';
  card_id: string;
  card: ConnectionCard;
  /** Absent: the agent of this chat asks. */
  subagent?: CardSubagent;
  words: ConnectionCardWords;
  state:
    | 'pending'
    | 'connected'
    | 'allowed_once'
    | 'always_allowed'
    | 'everything_allowed'
    | 'allowed_by_dangerous_mode'
    /** The program of the agent does not ask any more. */
    | 'allowed_by_program_mode'
    | 'declined'
    /** The account went away, a permission now blocks it, or the conversation ended. */
    | 'canceled'
    | 'changed'
    | 'undone';
  delivery: RequestDelivery | null;
}

export type ViewRowBody =
  | AgentTurnStartedRowBody
  | BackgroundTaskStartedRowBody
  | BackgroundTaskEndedRowBody
  | CredentialRequestRowBody
  | ConnectionCardRowBody
  | PromptRowBody
  | RefusedPromptRowBody
  | UndeliveredPromptRowBody
  | AgentMessageRowBody
  | MessageToAgentRowBody
  | ToolCallRowBody
  | PermissionRowBody
  | UserInputRowBody
  | ModelRowBody
  | UsageRowBody
  | TurnEndingRowBody
  | MarkerRowBody
  | CommandReplyRowBody
  | SafetyCheckRefusedRowBody
  | SystemNoticeRowBody
  | TicketCreatedRowBody
  | ManagerCreatedRowBody
  | ManagerSetupRowBody
  | PackageDraftedRowBody
  | ProposalFiledRowBody
  | ProposalDecidedRowBody;

export interface ViewBodyReference {
  body_id: string;
  version: string;
  byte_count: number;
  media_type: 'application/json' | 'text/markdown' | 'text/plain';
}

export interface InlineRowBody {
  kind: 'inline';
  value: ViewRowBody;
}

export interface DeferredRowBody {
  kind: 'deferred';
  reference: ViewBodyReference;
}

export type DeliveredRowBody = InlineRowBody | DeferredRowBody;

export interface ViewOrder {
  sequence: number;
  slot: number;
}

export type LinkedMedia = Record<
  string,
  {
    kind: 'image' | 'video';
    width?: number;
    height?: number;
  } | null
>;

export interface ConversationViewRow {
  linked_media?: LinkedMedia;
  /** The places of the live pages in this message. The home keeps a copy of each one. */
  pages?: number[];
  kind: 'row';
  key: string;
  row_kind: ViewRowKind;
  order: ViewOrder;
  source_sequence: number;
  sender_message_id: string | null;
  changed_through_sequence: number;
  created_at: number;
  turn_key: string | null;
  work_group_key: string | null;
  parent_task_key?: string;
  fold_rule: 'never' | 'earlier_message' | 'work';
  body: DeliveredRowBody;
}

export interface ConversationViewTurn {
  kind: 'turn';
  key: string;
  order: ViewOrder;
  changed_through_sequence: number;
  settled: boolean;
  stopped: boolean;
  started_at_unix_milliseconds: number | null;
  ending: ConversationTurnEnding | null;
  duration_seconds: number | null;
  tool_call_count: number;
  folded_message_count: number;
  latest_message_key: string | null;
  is_latest: boolean;
}

export interface ConversationViewWorkGroup {
  kind: 'work_group';
  key: string;
  order: ViewOrder;
  changed_through_sequence: number;
  turn_key: string | null;
  entry_count: number;
  latest_entry_key: string;
  settled: boolean;
  call_summary?: ViewWorkGroupCallSummary;
}

export interface ViewWorkGroupCallSummary {
  kinds: Array<{ kind: string; count: number }>;
  failed_count: number;
}

export type ConversationViewItem =
  ConversationViewRow | ConversationViewTurn | ConversationViewWorkGroup;

export interface ViewHistoryScope {
  kind: 'timeline' | 'turn' | 'work_group';
  key: string | null;
}

export interface ViewPageCursor {
  projection_version: number;
  lens: ConversationViewLens;
  scope: ViewHistoryScope;
  order: ViewOrder;
}

export interface ViewCoverage {
  through_sequence: number;
}

export interface ConversationViewPage {
  conversation_id: string;
  protocol_version: number;
  projection_version: number;
  lens: ConversationViewLens;
  scope: ViewHistoryScope;
  items: Array<ConversationViewItem>;
  older: ViewPageCursor | null;
  newer: ViewPageCursor | null;
  body_bytes: number;
}

export interface ViewRequestIdentity {
  kind: 'permission' | 'user_input';
  request_id: string;
  row_key: string;
  source_sequence: number;
}

export interface ViewLiveOutput {
  runtime_epoch: string;
  turn_key: string;
  version: number;
  byte_count: number;
  reference: ViewBodyReference;
}

export interface ViewRestText {
  kind: 'prompt' | 'agent_turn_started' | 'agent_message' | 'streaming_agent_message';
  sender_label: string | null;
  excerpt: string;
}

export interface ViewRestDelivery {
  kind: 'prompt_refused' | 'prompt_uncertain' | 'prompt_discarded';
  sender_label: string;
  refusal_reason: PromptDeliveryRefusalReason | null;
  refusal_detail_excerpt: string | null;
}

export interface ViewRestTool {
  kind: 'tool_call';
  tool_call_id: string;
  title: string;
  tool_kind: string;
  body: DeliveredRowBody;
}

export type ViewRestEvent =
  ViewRestText | ViewRestDelivery | ViewRestTool | TurnEndingRowBody | MarkerRowBody;

export interface ViewPlanProgress {
  total_count: number;
  completed_count: number;
  current_position: number | null;
  current_text_excerpt: string | null;
  has_unfinished_entry: boolean;
}

export interface ViewRestFacts {
  latest_happened: ViewRestEvent | null;
  latest_turn: ConversationViewTurn | null;
  background_work?: {
    key: string;
    started_at_unix_milliseconds: number;
    duration_seconds: number | null;
    hidden_in_focus: boolean;
  };
  latest_tool: ViewRestTool | null;
  permission_title_excerpt: string | null;
  latest_owner_message_sequence: number;
  latest_owner_message_preview: string | null;
  last_boundary_failed: boolean;
  plan_progress: ViewPlanProgress;
}

export interface ViewBackgroundTask {
  task_id: string;
  task_description: string;
}

export interface ConversationViewStatus {
  diagnostics_expired: boolean;
  runtime_epoch: string;
  revision: number;
  activity_at_unix_milliseconds: number | null;
  /** Changes when a message waiting for this conversation is admitted, held or settled.
   *  Read the conversation's held prompts and pending messages again when it does. */
  waiting_messages_revision: number;
  rest: ViewRestFacts;
  authority: 'current' | 'unknown';
  activity: ConversationActivity | null;
  turn_key: string | null;
  turn_running: boolean | null;
  stopped_without_ending: boolean;
  background_tasks: Array<ViewBackgroundTask>;
  /** The home watches the checks of a pull request for this agent. An older home omits it. */
  waiting_for_checks?: boolean;
  /** The start waits while an update writes the files of the agent program. */
  waiting_for_program?: true;
  pending_permission: ViewRequestIdentity | null;
  pending_user_input: ViewRequestIdentity | null;
  plan: ViewBodyReference | null;
  live_output: ViewLiveOutput | null;
  live_tool_key: string | null;
  live_tool_progress: ViewBodyReference | null;
  /** "sequence:place" of each live page that has the User's answer. */
  answered_pages: string[];
}

export interface ConversationViewSnapshot {
  page: ConversationViewPage;
  coverage: ViewCoverage;
  status: ConversationViewStatus;
  /** The lenses this home reads. An older home omits it and reads Focus and Full. */
  supported_lenses?: Array<ConversationViewLens>;
}

export interface ViewRetainedRange {
  scope: ViewHistoryScope;
  first: ViewOrder;
  last: ViewOrder;
}

export interface ViewScopeChanges {
  scope: ViewHistoryScope;
  item_keys: Array<string>;
  removed_keys: Array<string>;
}

export interface ViewTailChanges {
  kind: 'changes';
  conversation_id: string;
  protocol_version: number;
  projection_version: number;
  lens: ConversationViewLens;
  from_sequence: number;
  coverage: ViewCoverage;
  upserts: Array<ConversationViewItem>;
  scope_changes: Array<ViewScopeChanges>;
  removed_keys: Array<string>;
  invalidated_scopes: Array<ViewHistoryScope>;
  status: ConversationViewStatus;
}

/** On one ordered subscription only. The first frame always carries a full status. */
export type ViewTailDelta = Omit<ViewTailChanges, 'status'> & {
  status_delta: Partial<ConversationViewStatus>;
};

export interface ViewTailStatus {
  kind: 'status';
  conversation_id: string;
  lens: ConversationViewLens;
  coverage: ViewCoverage;
  status: ConversationViewStatus;
}

export interface ViewTailReset {
  kind: 'reset';
  reason: 'gap' | 'overflow' | 'projection_changed' | 'runtime_changed';
}

export type ConversationViewTail = ViewTailChanges | ViewTailDelta | ViewTailStatus | ViewTailReset;

export interface ViewBodyChunk {
  reference: ViewBodyReference;
  offset: number;
  text: string;
  next_offset: number | null;
}

export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanEntry {
  text: string;
  status: PlanEntryStatus;
}

export interface ViewPlanBody {
  entries: Array<PlanEntry>;
}

export interface ViewMessageReceipt {
  sender_message_id: string;
  source_sequence: number;
  fate: MessageOutcomeRowKind;
}

export interface ViewMessageReceipts {
  conversation_id: string;
  coverage: ViewCoverage;
  receipts: Array<ViewMessageReceipt>;
}
