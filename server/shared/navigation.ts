import type { TicketPresentation, TicketGroup } from '../tickets/logic/status_presentation.ts';
import type { ConnectionCardRowBody, CredentialRequestRowBody } from './conversationView.ts';
import type { ConversationActivity } from '../conversation/activity.ts';
import type { PrincipalValue } from './identity.ts';

export const WIRE_VERSION = 2;
export const VIEW_WIRE_VERSION = 3;
export const VIEW_PROJECTION_VERSION = 8;
export const SCHEMA_VERSION = 11;
export const SUPPORTED_SEMANTICS = 'attention-knowledge-v11-recap-freshness' as const;
export type RecordKind =
  'ticket' | 'manager' | 'chief' | 'conversation' | 'address' | 'totals' | 'project';

export interface RecordKey {
  kind: RecordKind;
  id: string;
}

export type { PrincipalValue };

export interface WorkerSetup {
  step: 'preparing_workspace' | 'waiting_for_skills' | 'starting_worker';
  began_at: number;
  machine_id: string;
  /** The machine has no copy of this code yet, so the first one can take minutes. */
  first_copy?: true;
}

export interface TicketValue {
  stage_display?: { label: string; mark: string };
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage_label: string;
  ceiling_label?: string;
  workflow_label: string;
  stage: string;
  ticket_status: string;
  blocked: boolean;
  updated_at: number;
  created_at: number;
  worker_step_claim_out: boolean;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  is_backlogged: boolean;
  ceiling: string;
  ceiling_holder: PrincipalValue;
  proposal_field: string | null;
  proposal_id: number;
  proposal_created_at: number | null;
  stage_ownership: string | null;
  gating_field: string | null;
  terminal: boolean;
  locale: string;
  machine_id: string;
  /** Absent in an older stored record, which means no setup. */
  worker_setup?: WorkerSetup | null;
}

export interface NavigationTicketIntegrityIssue {
  reason: string;
}

export interface BrokenTicketValue {
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage: string;
  ticket_status: 'errored';
  integrity_error: NavigationTicketIntegrityIssue;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  locale: string;
  machine_id: string;
  updated_at: number;
  created_at: number;
  is_backlogged: boolean;
}

export interface ManagerValue {
  sidebar_position: number;
  updated_at: number;
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  created_at: number;
  project_id: string | null;
  settled: boolean;
  archived_at?: number;
  conversation_id: string | null;
}

export interface ChiefValue {
  label: string;
  conversation_id: string | null;
}

export interface RawTurnValue {
  identity: string;
  turn_number: number;
  status: string;
}

export interface TurnStatusCounts {
  intent: number;
  running: number;
}

export interface RequestStatusCounts {
  pending: number;
  answering: number;
}

export interface AttemptStatusCounts {
  intent: number;
  unknown: number;
}

export interface LifecycleSummary {
  latest_turn: RawTurnValue | null;
  turn_status_counts: TurnStatusCounts;
  request_status_counts: RequestStatusCounts;
  attempt_status_counts: AttemptStatusCounts;
}

export interface SignalBits {
  account_used_up?: true;
  working: boolean;
  message_for_owner: boolean;
}

export interface CompleteAttention {
  activity: ConversationActivity;
  signal: SignalBits;
  awaiting_answer: boolean;
  last_turn_failed: boolean;
}

export interface DurableSignal {
  message_for_owner: boolean;
  last_turn_failed: boolean;
}

export interface CurrentAttentionKnowledge {
  current: CompleteAttention;
  durable: DurableSignal;
}

export type AttentionKnowledge = CurrentAttentionKnowledge;

export type PendingAsk =
  | {
      kind: 'permission';
      ask_id: string;
      title: string;
      detail: string | null;
      /** The agent's own words. Absent if it gave none. */
      reason?: string;
      options: Array<{ option_id: string; label: string; option_kind: string }>;
    }
  | {
      kind: 'user_input';
      request_id: string;
      can_decline?: true;
      questions: Array<{
        question_id: string;
        header: string;
        question: string;
        options: Array<{ label: string; description: string }>;
        multi_select: boolean;
        allow_other: boolean;
        /** The answer is words only: the agent cannot take a file with it. */
        text_only?: true;
      }>;
    }
  | {
      kind: 'credential_request';
      request: CredentialRequestRowBody;
    }
  | { kind: 'connection_card'; card: ConnectionCardRowBody };

/** One thing that a conversation asks the User. */
export interface WaitingAsk {
  /** It stays the same while the ask waits. */
  identity: string;
  created_at: number;
  kind: PendingAsk['kind'];
  /** The ID of the request or the card. */
  request_id: string;
  /** Null when it is too large for the record. The conversation then has it. */
  body: PendingAsk | null;
  /** The other conversations that wait for the same sign-in. */
  also_waiting: string[];
}

export interface ConversationValue {
  first_unread_owner_message_at: number | null;
  /** Each message that the User did not finish, oldest first. */
  waiting_messages?: Array<{ sequence: number; created_at: number; sent_at_ms?: number | null }>;
  /** Everything that Review shows as an ask of this conversation, oldest first. */
  waiting_asks?: WaitingAsk[];
  latest_ask_at?: number | null;
  latest_owner_message_sequence?: number | null;
  pending_ask?: PendingAsk | null;
  pending_ask_identity?: string | null;
  asks_in_review?: boolean;
  latest_sequence: number;
  owner_read_through_sequence: number;
  latest_agent_activity_sequence: number;
  latest_agent_activity_at: number | null;
  lifecycle_summary: LifecycleSummary;
  attention: AttentionKnowledge;
}

export interface AddressValue {
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  conversation_id: string;
  current: boolean;
  parent_kind: 'manager' | 'chief' | null;
  parent_id: string | null;
}

export interface TotalsValue {
  child_count: number;
  distinct_conversation_count: number;
}

export interface ProjectValue {
  name: string;
}

export interface TicketRecord {
  kind: 'ticket';
  id: string;
  value: TicketValue | BrokenTicketValue;
}

export interface ManagerRecord {
  kind: 'manager';
  id: string;
  value: ManagerValue;
}

export interface ChiefRecord {
  kind: 'chief';
  id: string;
  value: ChiefValue;
}

export interface ConversationRecord {
  kind: 'conversation';
  id: string;
  value: ConversationValue;
}

export interface AddressRecord {
  kind: 'address';
  id: string;
  value: AddressValue;
}

export interface TotalsRecord {
  kind: 'totals';
  id: string;
  value: TotalsValue;
}

export interface ProjectRecord {
  kind: 'project';
  id: string;
  value: ProjectValue;
}

export type NavigationRecord =
  | TicketRecord
  | ManagerRecord
  | ChiefRecord
  | ConversationRecord
  | AddressRecord
  | TotalsRecord
  | ProjectRecord;

export interface Continuity {
  scope: string;
  schema_version: number;
  semantics: typeof SUPPORTED_SEMANTICS;
  epoch: string;
  revision: string;
}

export interface Snapshot {
  scope: string;
  schema_version: number;
  semantics: typeof SUPPORTED_SEMANTICS;
  epoch: string;
  revision: string;
  records: Array<NavigationRecord>;
}

export interface RevisionBatch {
  scope: string;
  schema_version: number;
  semantics: typeof SUPPORTED_SEMANTICS;
  epoch: string;
  base_revision: string;
  revision: string;
  upserts: Array<NavigationRecord>;
  deletes: Array<RecordKey>;
}

export interface JournalPage {
  scope: string;
  schema_version: number;
  semantics: typeof SUPPORTED_SEMANTICS;
  epoch: string;
  revision: string;
  batches: Array<RevisionBatch>;
  has_more: boolean;
}

export type ResetReason =
  | 'invalid_cursor'
  | 'incompatible_continuity'
  | 'expired_history'
  | 'future_cursor'
  | 'journal_gap'
  | 'subscriber_overflow';

export interface Cursor {
  scope: string;
  schema_version: number;
  semantics: typeof SUPPORTED_SEMANTICS;
  epoch: string;
  revision: string;
  wire_version: typeof WIRE_VERSION;
}

export interface CurrentAvailability {
  state: 'current';
  generation: string;
  reason: null;
}

export interface SignalPermit {
  scope: string;
  runtime_epoch: string;
  installation_id: string;
  generation: string;
}

export interface CurrentAuthority {
  delivery_session_id: string;
  availability: CurrentAvailability;
  permit: SignalPermit;
}

export interface CurrentSnapshotResponse {
  wire_version: typeof WIRE_VERSION;
  mode: 'current';
  authority: CurrentAuthority;
  cursor: string;
  snapshot: Snapshot;
}

export type SnapshotResponse = CurrentSnapshotResponse;

export interface BatchEnvelope {
  wire_version: typeof WIRE_VERSION;
  authority: CurrentAuthority;
  batch: RevisionBatch;
}

export interface Reset {
  wire_version: typeof WIRE_VERSION;
  reason:
    | 'invalid_cursor'
    | 'incompatible_continuity'
    | 'expired_history'
    | 'future_cursor'
    | 'journal_gap'
    | 'subscriber_overflow';
  snapshot_url: string;
}

export interface ReplayPage {
  batches: Array<RevisionBatch>;
  has_more: boolean;
}

export type ViewSection =
  'rail_parents' | 'rail_tickets' | 'active_tickets' | 'children' | 'settled' | 'unread';

export type ViewGroup = 'all' | TicketGroup;

export interface ViewOwner {
  kind: 'chief' | 'manager' | 'ticket';
  id: string;
}

export interface ViewWindowRequest {
  section: ViewSection;
  owner: ViewOwner | null;
  group: ViewGroup;
  child_filter: 'all' | 'active' | 'backlogged' | 'done';
  anchor: string | null;
  direction: 'after' | 'before';
  limit: number;
  /** The position in the whole list of the first row to send. It replaces the anchor. */
  start?: number;
}

export interface ReviewHistoryKey {
  kind: 'ticket' | 'conversation';
  id: string;
}

export interface ReviewSummary {
  skipped: number;
  new: number;
}

export interface ViewRequest {
  projection_version: typeof VIEW_PROJECTION_VERSION;
  scope_generation: number;
  locale: string;
  selected: ViewOwner | null;
  selected_conversation_id: string | null;
  windows: Array<ViewWindowRequest>;
}

export type ViewTicketValue = Omit<TicketValue, 'worker_setup'> & TicketPresentation;

export type ViewBrokenTicketValue = BrokenTicketValue & TicketPresentation;

export type ViewManagerValue = ManagerValue;

export interface ViewSettledManagerValue {
  title: string;
  created_at: number;
  updated_at: number;
  settled: true;
  conversation_id: string | null;
}

export type ViewConversationValue = Pick<
  ConversationValue,
  | 'first_unread_owner_message_at'
  | 'latest_ask_at'
  | 'latest_owner_message_sequence'
  | 'pending_ask'
  | 'owner_read_through_sequence'
  | 'attention'
>;

export interface ViewTicketRecord {
  kind: 'ticket';
  id: string;
  value: ViewTicketValue | ViewBrokenTicketValue;
}

export interface ViewManagerRecord {
  kind: 'manager';
  id: string;
  value: ViewManagerValue;
}

export interface ViewSettledManagerRecord {
  kind: 'manager';
  id: string;
  value: ViewSettledManagerValue;
}

export interface ViewConversationRecord {
  kind: 'conversation';
  id: string;
  value: ViewConversationValue;
}

export type ViewRecord =
  | ViewTicketRecord
  | ViewManagerRecord
  | ViewSettledManagerRecord
  | ViewConversationRecord
  | ChiefRecord
  | AddressRecord
  | ProjectRecord;

export interface ViewWindow {
  window_id: string;
  request: ViewWindowRequest;
  members: Array<RecordKey>;
  total: number;
  /** The position of the first member in the whole list. */
  first_position: number;
  previous: string | null;
  next: string | null;
  forward_overlap: string | null;
  backward_overlap: string | null;
}

export interface ViewCounts {
  running_conversations: number;
  out_claims: number;
  review: number;
  unread: number;
  settled: number;
}

/** A Ticket that is not Done and whose Worker works now, with the card it belongs to. */
export interface ViewWorkingTicket {
  group: TicketGroup;
  id: string;
  parent_kind: 'chief' | 'manager';
  parent_id: string;
  machine_id: string;
  locale: string;
}

export interface ViewContent {
  records: Array<ViewRecord>;
  windows: Array<ViewWindow>;
  counts: ViewCounts;
  /** Every one of them, in ID order. The windows hold only some of a card's Tickets. */
  working_tickets: Array<ViewWorkingTicket>;
}

export interface ViewIdentity {
  wire_version: typeof VIEW_WIRE_VERSION;
  projection_version: typeof VIEW_PROJECTION_VERSION;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
}

export interface CurrentViewSnapshot {
  wire_version: typeof VIEW_WIRE_VERSION;
  projection_version: typeof VIEW_PROJECTION_VERSION;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: 'snapshot';
  mode: 'current';
  authority: CurrentAuthority;
  content: ViewContent;
}

export type ViewSnapshot = CurrentViewSnapshot;

export interface ViewPatch {
  wire_version: typeof VIEW_WIRE_VERSION;
  projection_version: typeof VIEW_PROJECTION_VERSION;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: 'patch';
  authority: CurrentAuthority;
  previous_coverage: Continuity;
  previous_content_version: string;
  upserts: Array<ViewRecord>;
  evictions: Array<RecordKey>;
  window_order?: Array<string>;
  windows: Array<ViewWindow>;
  counts: ViewCounts;
  /** The whole new list, or absent while it did not change. */
  working_tickets?: Array<ViewWorkingTicket>;
}

export interface ViewCheckpoint {
  wire_version: typeof VIEW_WIRE_VERSION;
  projection_version: typeof VIEW_PROJECTION_VERSION;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: 'checkpoint';
  authority: CurrentAuthority;
  previous_coverage: Continuity;
}

export interface ViewReset {
  event: 'reset';
  wire_version: typeof VIEW_WIRE_VERSION;
  view_id: string;
  scope_generation: number;
  reason: 'authority_changed' | 'source_changed' | 'overflow' | 'view_unavailable';
}

export interface ViewRescope extends Omit<ViewPatch, 'event'> {
  event: 'rescope';
}

export type ViewFrame = ViewSnapshot | ViewPatch | ViewRescope | ViewCheckpoint | ViewReset;

interface ReviewPartItem {
  /** It stays the same while the thing waits. */
  id: string;
  title: string;
  waiting_since: number;
}

interface ReviewConversationPartItem extends ReviewPartItem {
  conversation_id: string;
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
}

export interface NavigationReviewProposalItem extends ReviewPartItem {
  review_item_type: 'proposal';
  ticket_id: string;
  field: string;
  proposal_field: string;
  proposal_id: number;
}

export interface ReviewMessageItem extends ReviewConversationPartItem {
  sent_at_ms?: number | null;
  review_item_type: 'message';
  sequence: number;
  /** The newest message that waits in the conversation. */
  latest_sequence: number;
}

export interface ReviewAskItem extends ReviewConversationPartItem {
  review_item_type: 'ask';
  ask_kind: PendingAsk['kind'];
  request_id: string;
  pending_ask: PendingAsk | null;
  /** The names of the others who wait for the same sign-in. */
  also_waiting: string[];
}

export type ReviewPart = ReviewMessageItem | NavigationReviewProposalItem | ReviewAskItem;

/** Everything that waits from one person, oldest first. */
export interface NavigationReviewPageItem {
  review_item_type: 'page';
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  conversation_id: string | null;
  title: string;
  waiting_since: number;
  recap: string;
  parts: ReviewPart[];
}

/** All claims of the memory that wait for the User. */
export interface NavigationReviewClaimsItem {
  review_item_type: 'claims';
  title: string;
  waiting_since: number;
  newest: number;
}

/** The first text on how The Boss and all Managers work with the User. */
export interface NavigationReviewWorkingTextItem {
  review_item_type: 'working_text';
  title: string;
  waiting_since: number;
  text: string;
}

export type NavigationReviewItem =
  NavigationReviewPageItem | NavigationReviewWorkingTextItem | NavigationReviewClaimsItem;
