import { markdown_text } from '../../core/markdown_text.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { is_complete_attention } from '../../conversation/publication/attention_shape.ts';
import { published_attention } from '../../conversation/publication/persistence.ts';
import { shown_question } from '../../conversation/activity.ts';
import { read_question } from '../../conversation/publication/questions.ts';
import type {
  ConversationValue,
  LifecycleSummary,
  PendingAsk,
  CurrentAttentionKnowledge,
  WaitingAsk,
} from '../../shared/navigation.ts';
import { PENDING_ASK_MAXIMUM_BYTES, RECAP_PREVIEW_CHARACTERS } from './derivation_configuration.ts';
import { digest } from '../logic/json.ts';
import { PlannerError } from '../../core/contracts.ts';
import { waiting_asks } from '../../connections/waiting.ts';
import type { WaitingAsk as ConnectionAsk } from '../../connections/waiting.ts';
import type { OpenQuestion } from '../../conversation/contracts.ts';
import { USER_MESSAGE } from '../../shared/conversation.ts';
export type Row = Record<string, any>;
import type { ManifestStage as WorkflowStage } from '../../shared/workflow.ts';
export type { WorkflowStage };
export interface Workflow {
  label: string;
  stages: WorkflowStage[];
}
export interface DerivationContext {
  workflows: Map<string, Workflow>;
  ticketOwners?: Map<string, Map<string, Row>>;
}
export const newDerivationContext = (): DerivationContext => ({ workflows: new Map() });
export function hasColumn(sql: ReadSql, table: string, column: string): boolean {
  return !!sql.get('SELECT 1 FROM pragma_table_info(?) WHERE name=?', [table, column]);
}
export function recapPreview(recap: string): string {
  const compact = markdown_text(recap, true).trim().split(/\s+/u).join(' ');
  const points = [...compact];
  return points.length <= RECAP_PREVIEW_CHARACTERS
    ? compact
    : points
        .slice(0, RECAP_PREVIEW_CHARACTERS - 1)
        .join('')
        .trimEnd() + '…';
}
export function storedWorkflow(raw: string, context: DerivationContext): Workflow {
  const saved = context.workflows.get(raw);
  if (saved) return saved;
  const parsed = JSON.parse(raw) as Workflow;
  if (!parsed || typeof parsed.label !== 'string' || !Array.isArray(parsed.stages))
    throw new Error('saved Ticket workflow is malformed');
  for (const stage of parsed.stages) {
    if (
      typeof stage.id !== 'string' ||
      typeof stage.label !== 'string' ||
      typeof stage.is_terminal !== 'boolean' ||
      (stage.gating_field !== null && typeof stage.gating_field !== 'string') ||
      (stage.ownership_mode !== null &&
        !['worker', 'user', 'command'].includes(stage.ownership_mode))
    )
      throw new Error('saved Ticket workflow stage is malformed');
  }
  context.workflows.set(raw, parsed);
  return parsed;
}
export function proposal(raw: string | null): Row | null {
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![
      'body,created_at,field,proposed_by',
      'body,command_run,created_at,field,proposed_by',
    ].includes(Object.keys(value).sort().join(',')) ||
    ['field', 'body', 'proposed_by'].some((key) => typeof value[key] !== 'string') ||
    !Number.isInteger(value.created_at)
  )
    throw new PlannerError('validation', 'corrupt ticket field state');
  return value;
}
const SAFE_REASONS = new Set([
  'PlannerError: unknown worker type (worker_type)',
  'PlannerError: stage outside the linear order (stage)',
  "PlannerError: ceiling outside the type's range (ceiling)",
  'PlannerError: ceiling holder does not exist (ceiling_holder)',
  'PlannerError: a Ticket cannot hold its own ceiling (ceiling_holder)',
  'PlannerError: corrupt ticket field state (fields or proposal)',
  'PlannerError: invalid stored Ticket structure',
  'JSONDecodeError: malformed stored JSON',
  'KeyError: missing stored Ticket member',
  'TypeError: invalid stored Ticket member type',
  'ValueError: invalid stored Ticket member value',
  'TicketIntegrityError: structural fault reason unavailable',
]);
export const safeReason = (reason: string): string =>
  SAFE_REASONS.has(reason) ? reason : 'TicketIntegrityError: structural fault reason unavailable';
export function lifecycleSummary(sql: ReadSql, id: string): LifecycleSummary {
  const latest = sql.get<{ identity: string; turn_number: number; status: string }>(
    "SELECT identity,turn_number,status FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_latest_turn WHERE conversation_id=? AND kind='turn' ORDER BY turn_number DESC,identity DESC LIMIT 1",
    [id],
  );
  const rows = sql.all<{ kind: string; status: string; count: number }>(
    "SELECT kind,status,COUNT(*) AS count FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_unresolved WHERE conversation_id=? AND ((kind='turn' AND status IN ('intent','running')) OR (kind='request' AND status IN ('pending','answering')) OR (kind='attempt' AND status IN ('intent','unknown'))) GROUP BY kind,status",
    [id],
  );
  const count = (kind: string, status: string) =>
    rows.find((row) => row.kind === kind && row.status === status)?.count ?? 0;
  return {
    latest_turn: latest ?? null,
    turn_status_counts: { intent: count('turn', 'intent'), running: count('turn', 'running') },
    request_status_counts: {
      pending: count('request', 'pending'),
      answering: count('request', 'answering'),
    },
    attempt_status_counts: {
      intent: count('attempt', 'intent'),
      unknown: count('attempt', 'unknown'),
    },
  };
}
export function currentAttention(sql: ReadSql, id: string): CurrentAttentionKnowledge {
  const row = sql.get<Row>(
    'SELECT p.runtime_epoch,p.conversation_revision,p.attention,i.runtime_epoch AS installed_epoch,i.installation_id,i.scope FROM navigation_signal_publications p JOIN navigation_signal_installation i ON i.singleton=1 WHERE p.conversation_id=?',
    [id],
  );
  if (
    !row ||
    row.attention === null ||
    row.runtime_epoch !== row.installed_epoch ||
    !row.runtime_epoch ||
    !row.installation_id ||
    !row.scope
  )
    throw new Error('Signal attention lacks current complete coverage');
  if (!/^(0|[1-9][0-9]*)$/.test(row.conversation_revision))
    throw new Error('revision must be a canonical decimal string');
  const current = JSON.parse(row.attention);
  if (!is_complete_attention(current))
    throw new Error('Signal attention requires exact complete facts');
  // The clients read the flags. Only the shown question goes out, as the record's pending ask.
  const {
    open_questions: _,
    unread_urgent_message: __,
    review_ask: ___,
    review_sign_ins: ____,
    waiting_sign_ins: _____,
    ...flags
  } = current;
  return {
    current: flags,
    durable: {
      message_for_owner: current.signal.message_for_owner,
      last_turn_failed: current.last_turn_failed,
    },
  };
}

/** False while Review shows the sign-in that this one waits for on the page of another one. */
export function asksInReview(sql: ReadSql, id: string): boolean {
  return !!published_attention(sql, [id]).get(id)?.review_ask;
}

/** The messages that the User did not finish, oldest first. */
export function waitingMessages(
  sql: ReadSql,
  id: string,
): NonNullable<ConversationValue['waiting_messages']> {
  return sql.all(
    `SELECT e.sequence,e.created_at,json_extract(e.payload,'$.sent_at_unix_milliseconds') AS sent_at_ms
     FROM conversations c JOIN conversation_events e USING(conversation_id)
     WHERE c.conversation_id=? AND e.kind='${USER_MESSAGE}' AND e.sequence>c.owner_read_through_sequence
       AND e.sequence NOT IN (SELECT value FROM json_each(c.owner_finished_sequences))
     ORDER BY e.sequence`,
    [id],
  );
}

/** The one ask that a list with room for one shows. A question of the turn comes first. */
export function pendingAsk(sql: ReadSql, id: string): WaitingAsk | null {
  const published = published_attention(sql, [id]).get(id);
  const question = published ? shown_question(published.open_questions) : null;
  if (question) return questionAsk(sql, id, question);
  const review_ask = published?.review_ask;
  const [first] = waiting_asks(sql, id, review_ask?.kind === 'sign_in' ? review_ask.card_id : null);
  return first ? connectionAsk(id, first) : null;
}

/** Each ask of this conversation that Review shows, oldest first. */
export function waitingAsks(sql: ReadSql, id: string): WaitingAsk[] {
  const published = published_attention(sql, [id]).get(id);
  if (!published) return [];
  const sign_ins = new Map(
    published.review_sign_ins.map(({ card_id, also_waiting }) => [card_id, also_waiting]),
  );
  return [
    ...published.open_questions.map((question) => questionAsk(sql, id, question)),
    ...waiting_asks(sql, id).flatMap((ask) => {
      if (!('card' in ask) || ask.card.card.type !== 'sign_in') return [connectionAsk(id, ask)];
      const also_waiting = sign_ins.get(ask.card.card_id);
      return also_waiting ? [{ ...connectionAsk(id, ask), also_waiting: [...also_waiting] }] : [];
    }),
  ].sort((a, b) => a.created_at - b.created_at);
}

const inlineBody = (body: PendingAsk): PendingAsk | null =>
  Buffer.byteLength(JSON.stringify(body)) > PENDING_ASK_MAXIMUM_BYTES ? null : body;

function connectionAsk(id: string, ask: ConnectionAsk): WaitingAsk {
  const [kind, request_id, body] =
    'card' in ask
      ? ([
          'connection_card',
          ask.card.card_id,
          { kind: 'connection_card', card: ask.card },
        ] as const)
      : ([
          'credential_request',
          ask.request.request_id,
          { kind: 'credential_request', request: ask.request },
        ] as const);
  return {
    identity: digest([id, kind, request_id]),
    created_at: ask.created_at,
    kind,
    request_id,
    body: inlineBody(body),
    also_waiting: [],
  };
}

/** A key request outlives its turn, so it is not one of these. */
function questionAsk(sql: ReadSql, id: string, question: OpenQuestion): WaitingAsk {
  const asked = question.kind === 'permission' ? 'permission_asked' : 'user_input_requested';
  return {
    identity: digest([id, asked, question.sequence]),
    created_at: question.asked_at,
    kind: question.kind,
    request_id: question.request_id,
    body: inlineBody(read_question(sql, id, question)),
    also_waiting: [],
  };
}
