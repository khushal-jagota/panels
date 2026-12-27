import { CHIEF_AGENT_KEY, ticket_is_archived } from '../managers/supervisors.ts';
import type { ConversationAttention } from '../conversation/contracts.ts';
import { shown_question } from '../conversation/activity.ts';
import { current_attention } from '../conversation/publication/attention.ts';
import { has_connection_permission_ask } from '../connections/waiting.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { notice_after_commit } from '../core/database/index.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { capture_gate } from '../attention/history.ts';
import { optional_edge_context_json } from './context.ts';
import { workflow_from_row } from '../worker_types/store.ts';
import { ticket_actions, derive_ticket_status } from '../tickets/logic/status_presentation.ts';
import { URGENT_MESSAGE_TYPE, URGENT_SUBJECT_KEY, type EdgeKey } from './contracts.ts';
export const TASK_ALERT_IS_CURRENT = `(d.subject_kind!='ticket'
  OR d.notification_type NOT IN ('awaiting_approval','assigned','awaiting_answer')
  OR (EXISTS (SELECT 1 FROM tickets t WHERE t.id=d.subject_id AND t.is_backlogged=0 AND NOT ${ticket_is_archived('t')})
    AND EXISTS (SELECT 1 FROM notification_attention_state a
      WHERE a.subject_kind=d.subject_kind AND a.subject_id=d.subject_id
        AND a.notification_type=d.notification_type AND a.active=1 AND a.generation=d.generation)))`;
export function task_alert_is_current(sql: ReadSql, edge: EdgeKey): boolean {
  return !!sql.get<{ current: number }>(
    `SELECT ${TASK_ALERT_IS_CURRENT} AS current FROM
      (SELECT ? AS subject_kind,? AS subject_id,? AS notification_type,? AS generation) d`,
    [edge.subject_kind, edge.subject_id, edge.notification_type, edge.generation],
  )?.current;
}
const URGENT_MESSAGES_ENABLED = `COALESCE((SELECT enabled FROM notification_preferences
  WHERE subject_key='${URGENT_SUBJECT_KEY}' AND notification_type='${URGENT_MESSAGE_TYPE}'),1)`;
export const DELIVERY_IS_URGENT = `(${URGENT_MESSAGES_ENABLED} AND EXISTS (
  SELECT 1 FROM notification_attention_edges e
  WHERE e.subject_kind=d.subject_kind AND e.subject_id=d.subject_id
    AND e.notification_type=d.notification_type AND e.generation=d.generation
    AND json_extract(e.context_json,'$.urgent_message') IS NOT NULL))`;
/** Whether the alert was for a missing sign-in. A question after it makes an alert of its own. */
function alerted_for_sign_in(
  sql: ReadSql,
  subject_kind: string,
  subject_id: string,
  generation: number,
): boolean {
  return !!sql.get(
    `SELECT 1 FROM notification_attention_edges
     WHERE subject_kind=? AND subject_id=? AND notification_type='awaiting_answer'
       AND generation=? AND json_extract(context_json,'$.sign_in')`,
    [subject_kind, subject_id, generation],
  );
}
export function record_attention(
  sql: TransactionSql,
  subject_kind: string,
  subject_id: string,
  notification_type: string,
  active: boolean,
  changed_at: number | (() => number),
  gate = true,
  conversation?: ConversationAttention,
  connection_permission_ask = false,
  alerts = true,
): void {
  const prior = sql.get<{ active: number; generation: number }>(
    `SELECT active,generation FROM notification_attention_state
     WHERE subject_kind=? AND subject_id=? AND notification_type=?`,
    [subject_kind, subject_id, notification_type],
  );
  const urgent_message =
    active && notification_type === 'awaiting_reply'
      ? (conversation?.unread_urgent_message ?? null)
      : null;
  const for_sign_in = conversation?.review_ask?.kind === 'sign_in';
  if (prior && !!prior.active === active) {
    if (active && notification_type === 'awaiting_answer') {
      const after_sign_in = alerted_for_sign_in(sql, subject_kind, subject_id, prior.generation);
      if (for_sign_in && !after_sign_in)
        // The question ended and the sign-in still waits, so the next question alerts again.
        sql.run(
          `UPDATE notification_attention_edges
           SET context_json=json_set(COALESCE(context_json,'{}'),'$.sign_in',json('true'))
           WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=?`,
          [subject_kind, subject_id, notification_type, prior.generation],
        );
      if (for_sign_in || !after_sign_in) return;
    } else {
      if (urgent_message === null) return;
      // An urgent message makes its own edge while an older message is still unread.
      const alerted = sql.get<{ urgent_message: string | null; enabled: number }>(
        `SELECT json_extract(context_json,'$.urgent_message') AS urgent_message,
           ${URGENT_MESSAGES_ENABLED} AS enabled FROM notification_attention_edges
         WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=?`,
        [subject_kind, subject_id, notification_type, prior.generation],
      );
      if (alerted?.urgent_message === urgent_message) return;
      if (alerted && !alerted.enabled) {
        // Keep it as seen, so that turning the switch on later does not replay it.
        sql.run(
          `UPDATE notification_attention_edges
           SET context_json=json_set(COALESCE(context_json,'{}'),'$.urgent_message',?)
           WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=?`,
          [urgent_message, subject_kind, subject_id, notification_type, prior.generation],
        );
        return;
      }
    }
  }
  notice_after_commit(sql, ATTENTION_CHANGED);
  const now = typeof changed_at === 'number' ? changed_at : changed_at();
  let generation = prior?.generation ?? 0;
  if (gate && subject_kind === 'ticket' && notification_type === 'awaiting_approval')
    capture_gate(sql, { ticket_id: subject_id, active, now });
  if (active) {
    generation++;
    sql.run(
      `INSERT INTO notification_attention_edges
      (subject_kind,subject_id,notification_type,generation,occurred_at,context_json,decided) VALUES (?,?,?,?,?,?,?)`,
      [
        subject_kind,
        subject_id,
        notification_type,
        generation,
        now,
        notification_type === 'awaiting_answer' && for_sign_in
          ? JSON.stringify({ sign_in: true })
          : notification_type === 'awaiting_answer' &&
              (conversation?.open_questions.length
                ? shown_question(conversation.open_questions)?.kind === 'permission'
                : connection_permission_ask)
            ? JSON.stringify({ permission: true })
            : optional_edge_context_json(
                sql,
                subject_kind,
                subject_id,
                notification_type,
                urgent_message,
              ),
        // The delivery pass reads only undecided edges.
        Number(!alerts),
      ],
    );
  }
  sql.run(
    `INSERT INTO notification_attention_state
      (subject_kind,subject_id,notification_type,active,generation) VALUES (?,?,?,?,?)
    ON CONFLICT(subject_kind,subject_id,notification_type)
    DO UPDATE SET active=excluded.active,generation=excluded.generation`,
    [subject_kind, subject_id, notification_type, Number(active), generation],
  );
}
/**
 * No orphan scan runs, so a deleted subject must take its notification rows with it in the same
 * transaction.
 */
export function forget_notification_subject(
  sql: TransactionSql,
  subject_kind: 'ticket' | 'manager',
  subject_id: string,
): void {
  for (const table of [
    'notification_attention_edges',
    'notification_attention_state',
    'notification_deliveries',
  ])
    sql.run(`DELETE FROM ${table} WHERE subject_kind=? AND subject_id=?`, [
      subject_kind,
      subject_id,
    ]);
}
// Not every column, because a start reads this row of every Ticket.
export const TICKET_ATTENTION_ROWS = `SELECT tickets.id,tickets.stage,tickets.worker_type,
    tickets.workflow_json,tickets.pending_proposal,tickets.ceiling_holder,tickets.conversation_id,
    tickets.updated_at,tickets.is_backlogged,tickets.integrity_error_reason,
  (SELECT m.settled FROM managers m WHERE m.id=tickets.manager_id) parent_settled,
  (SELECT a.state FROM ticket_step_attempts a WHERE a.ticket_id=tickets.id AND a.state!='closed') step_attempt_state,
  EXISTS(SELECT 1 FROM ticket_blocks b JOIN tickets blocker ON blocker.id=b.blocking_ticket_id
    WHERE b.blocked_ticket_id=tickets.id AND blocker.stage != 'done') has_live_blocker
  FROM tickets`;
export interface TicketAttentionRow {
  id: string;
  stage: string;
  worker_type: string | null;
  workflow_json: string;
  step_attempt_state: string | null;
  pending_proposal: string | null;
  ceiling_holder: string;
  conversation_id: string | null;
  updated_at: number;
  is_backlogged: number;
  has_live_blocker: number;
  parent_settled: number | null;
  integrity_error_reason: string | null;
}
export type TicketAttentionFlags = Record<
  'awaiting_reply' | 'awaiting_answer' | 'awaiting_approval' | 'assigned' | 'errored',
  boolean
>;
export function ticket_attention_flags(
  row: TicketAttentionRow,
  conversation: ConversationAttention | undefined,
  workflow = workflow_from_row(row),
): TicketAttentionFlags {
  const stage = workflow.stages.find((s) => s.id === row.stage);
  const ticket_status = derive_ticket_status({
    has_pending_proposal: row.pending_proposal !== null,
    step_attempt_state: row.step_attempt_state,
    stage_ownership_mode: stage?.ownership_mode,
    has_live_blocker: !!row.has_live_blocker,
  });
  const { review_proposal, assigned, review_requests } = ticket_actions(
    {
      stage: row.stage,
      terminal: stage?.is_terminal,
      stage_ownership: stage?.ownership_mode,
      ticket_status,
      ceiling_holder: ticket_status === 'awaiting_approval' ? JSON.parse(row.ceiling_holder) : null,
      is_backlogged: !!row.is_backlogged,
      blocked: !!row.has_live_blocker,
      ...(row.integrity_error_reason ? { integrity_error: row.integrity_error_reason } : {}),
    },
    !!row.parent_settled,
  );
  return {
    awaiting_reply: conversation?.signal.message_for_owner ?? false,
    awaiting_answer: review_requests && !!conversation?.review_ask,
    awaiting_approval: review_proposal,
    assigned,
    errored: row.step_attempt_state === 'errored' || (conversation?.last_turn_failed ?? false),
  };
}
/** What a settled Manager holds out of Review. */
export const HELD_BY_SETTLEMENT = ['awaiting_approval', 'awaiting_answer'] as const;
/** A kind in `returning` waited before, so it shows in Review again without an alert. */
export function capture_ticket_attention(
  sql: TransactionSql,
  id: string,
  now: number,
  conversation_result?: ConversationAttention,
  returning: readonly string[] = [],
): void {
  const row = sql.get<TicketAttentionRow>(`${TICKET_ATTENTION_ROWS} WHERE tickets.id=?`, [id]);
  if (!row) return;
  const conversation =
    conversation_result ??
    (row.conversation_id
      ? current_attention(sql, [row.conversation_id]).get(row.conversation_id)
      : undefined);
  const connection_ask =
    row.conversation_id !== null && has_connection_permission_ask(sql, row.conversation_id);
  for (const [kind, active] of Object.entries(ticket_attention_flags(row, conversation)))
    record_attention(
      sql,
      'ticket',
      id,
      kind,
      active,
      now,
      true,
      conversation,
      connection_ask,
      !returning.includes(kind),
    );
}
export function agent_attention_flags(
  sql: ReadSql,
  agent_key: string,
  conversation_id: string | null,
  attention: ConversationAttention | undefined,
) {
  const open_question =
    !!attention?.open_questions.length ||
    (conversation_id !== null && has_connection_permission_ask(sql, conversation_id));
  const review_ask = attention?.review_ask ?? null;
  const awaiting_answer =
    open_question ||
    (agent_key === CHIEF_AGENT_KEY ? review_ask !== null : review_ask?.kind === 'sign_in');
  return [
    ['awaiting_reply', attention?.signal.message_for_owner ?? false],
    ['awaiting_answer', awaiting_answer],
    ['errored', attention?.last_turn_failed ?? false],
  ] as const;
}

/** The coordinator calls this with each attention that it publishes, in the same transaction. */
export function capture_conversation_attention(
  sql: TransactionSql,
  conversation_id: string,
  now: number,
  attention: ConversationAttention,
  before?: ConversationAttention,
): void {
  // The User already had an alert for a sign-in that waited here before it got the row.
  const { review_ask } = attention;
  const returning =
    review_ask?.kind === 'sign_in' && before?.waiting_sign_ins.includes(review_ask.card_id)
      ? ['awaiting_answer']
      : [];
  for (const row of sql.all<{ id: string }>(
    'SELECT id FROM tickets WHERE conversation_id=? ORDER BY id',
    [conversation_id],
  ))
    capture_ticket_attention(sql, row.id, now, attention, returning);
  for (const row of sql.all<{ agent_key: string; manager_id: string }>(
    `SELECT a.agent_key,i.id manager_id FROM agents a
     JOIN managers i ON a.agent_key='manager_' || i.id WHERE a.conversation_id=? ORDER BY i.id`,
    [conversation_id],
  )) {
    const connection_ask = has_connection_permission_ask(sql, conversation_id);
    for (const [kind, active] of agent_attention_flags(
      sql,
      row.agent_key,
      conversation_id,
      attention,
    ))
      record_attention(
        sql,
        'manager',
        row.manager_id,
        kind,
        active,
        now,
        true,
        attention,
        connection_ask,
        !returning.includes(kind),
      );
  }
}
export function reconcile_attention(
  sql: TransactionSql,
  desired: readonly {
    subject_kind: string;
    subject_id: string;
    notification_type: string;
    active: boolean;
    occurred_at: () => number;
    conversation?: ConversationAttention;
  }[],
): void {
  // Nearly every kind is off and stays off, which writes nothing. One read finds them all.
  const off = new Set(
    sql
      .all<{ subject_kind: string; subject_id: string; notification_type: string }>(
        `SELECT subject_kind,subject_id,notification_type FROM notification_attention_state
         WHERE active=0`,
      )
      .map((row) => JSON.stringify([row.subject_kind, row.subject_id, row.notification_type])),
  );
  for (const row of desired) {
    if (
      !row.active &&
      off.has(JSON.stringify([row.subject_kind, row.subject_id, row.notification_type]))
    )
      continue;
    record_attention(
      sql,
      row.subject_kind,
      row.subject_id,
      row.notification_type,
      row.active,
      row.occurred_at,
      true,
      row.conversation,
    );
  }
}
