import type { ConversationActivity } from '../../conversation/activity.ts';
import type { RecordKind } from '../../shared/navigation.ts';
export type Key = readonly [kind: string, id: string];
export type Fact = Record<string, any>;
export interface ProjectionMetadata {
  kind: string;
  id: string;
  content_hash: string;
  conversation_id: string | null;
  parent_kind: string | null;
  parent_id: string | null;
  owner_kind: string | null;
  owner_id: string | null;
  project_id: string | null;
  working: number;
  out_claim: number;
  review: number;
  unread: number;
  settled: number;
}
export interface Membership {
  section_key: string;
  profile: string;
  locale: string;
  kind: RecordKind;
  id: string;
  rank: number;
  title_key: Buffer;
  id_key: Buffer;
}
/** Intl exposes only comparison, not ICU sort-key bytes, so persist the complete operands. */
export interface SortOperand {
  mode: 'binary' | 'base' | 'variant';
  text: string;
  prefix: number | null;
}
export type Position = [number, Buffer, Buffer, string, string];
export type WindowPosition = Position;
export interface ReviewMessage {
  conversation_id: string;
  address_id: string;
  conversation: Fact;
  waiting_since: number;
}

export interface WorkingTask {
  task_description: string;
  started_at: number | null;
}
export interface WorkingAgent {
  reason: string | null;
  machine_id: string | null;
  machine_name: string | null;
  background_task_count: number;
  background_tasks: WorkingTask[];
  conversation_id: string;
  /** A `reviewer` has the ID and the title of the Ticket that it reviews. */
  kind: 'chief' | 'manager' | 'ticket' | 'reviewer' | 'subagent' | null;
  id: string | null;
  title: string | null;
  activity: ConversationActivity | null;
}
export interface WorkingAgents {
  running_conversations: number;
  agents: WorkingAgent[];
}
