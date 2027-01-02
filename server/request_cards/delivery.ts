/**
 * A card in a conversation that outlives its turn, and the prompt that tells the agent its result.
 * Key requests and connection cards share this.
 */
import { message_row } from '../message_delivery/data/messages.ts';
import { PROMPT_OUTCOMES } from '../conversation/record/data/sender.ts';
import type { Principal } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { stringify_python_json } from '../core/http/numeric_json.ts';
import { PromptDeliveryRefusalReason } from '../conversation/contracts.ts';
import type { ConversationEventKind, ConversationEventPayload } from '../conversation/events.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
import type { RequestDelivery, RequestDeliveryStatus } from '../shared/conversationView.ts';

export interface CardRow {
  conversation_id: string;
  requester_kind: Principal['kind'];
  requester_id: string;
  body: string;
  created_at: number;
  updated_at: number;
}
export interface DeliveryAttemptRow {
  attempt_id: string;
  sender_message_id: string;
  prompt: string;
  status: 'intent' | RequestDeliveryStatus;
  refusal_reason: string | null;
  created_at: number;
}
export interface CardTables<Body extends { delivery: RequestDelivery | null }> {
  readonly cards: string;
  readonly attempts: string;
  readonly key: string;
  readonly missing: string;
  decode(value: unknown): Body;
  id(body: Body): string;
  event(body: Body): ConversationEventPayload;
}
export function encoded(value: unknown): string {
  return stringify_python_json(value, { sort_keys: true, compact: true });
}
export function delivery_status(
  payload: ConversationEventPayload,
): readonly [RequestDeliveryStatus, string | null] | null {
  switch (payload.kind) {
    case 'prompt':
      return ['started', null];
    case 'prompt_delivery_uncertain':
      return ['queued', null];
    case 'prompt_delivery_refused': {
      const reason = payload.refusal_reason;
      return [
        reason === PromptDeliveryRefusalReason.write_to_backend_failed ? 'uncertain' : 'refused',
        reason,
      ];
    }
    case 'prompt_discarded':
      return ['canceled', null];
    default:
      return null;
  }
}
/** It outlives the identity of a sub-agent. */
const chat_of_message = (sql: ReadSql, message_id: string): string | null =>
  sql.get<{ conversation_id: string | null }>(
    'SELECT conversation_id FROM messages WHERE message_id=?',
    [message_id],
  )?.conversation_id ?? null;
function unixepoch(sql: ReadSql): number {
  return sql.get<{ now: number }>('SELECT unixepoch() AS now')!.now;
}

export class RequestCards<
  Body extends { delivery: RequestDelivery | null },
  Row extends CardRow = CardRow,
> {
  readonly tables: CardTables<Body>;
  constructor(tables: CardTables<Body>) {
    this.tables = tables;
  }
  row(sql: ReadSql, id: string): Row {
    const row = sql.get<Row>(`SELECT * FROM ${this.tables.cards} WHERE ${this.tables.key}=?`, [id]);
    if (row === undefined) throw new PlannerError('not_found', this.tables.missing);
    return row;
  }
  read(sql: ReadSql, id: string): Body {
    return this.tables.decode(JSON.parse(this.row(sql, id).body));
  }
  update(tx: TransactionSql, body: Body, now: number): ConversationEventPayload {
    tx.run(`UPDATE ${this.tables.cards} SET body=?,updated_at=? WHERE ${this.tables.key}=?`, [
      encoded(body),
      now,
      this.tables.id(body),
    ]);
    return this.tables.event(body);
  }
  attempt(sql: ReadSql, attempt_id: string): DeliveryAttemptRow | undefined {
    return sql.get<DeliveryAttemptRow>(`SELECT * FROM ${this.tables.attempts} WHERE attempt_id=?`, [
      attempt_id,
    ]);
  }
  /** Saves the prompt before it is sent. The caller then updates the card. */
  add_attempt(
    tx: TransactionSql,
    body: Body,
    options: { attempt_id: string; sender_message_id: string; prompt: string; now: number },
  ): string {
    tx.run(
      `INSERT INTO ${this.tables.attempts}
        (attempt_id,${this.tables.key},sender_message_id,prompt,status,created_at)
      VALUES(?,?,?,?,'intent',?)`,
      [
        options.attempt_id,
        this.tables.id(body),
        options.sender_message_id,
        options.prompt,
        options.now,
      ],
    );
    body.delivery = { attempt_id: options.attempt_id, status: 'pending', refusal_reason: null };
    return options.attempt_id;
  }
  settle_attempt(
    tx: TransactionSql,
    attempt_id: string,
    status: RequestDeliveryStatus,
    reason: string | null,
    now: number,
  ): ConversationEventPayload | null {
    const attempt = tx.get<DeliveryAttemptRow & { card: string }>(
      `SELECT *,${this.tables.key} AS card FROM ${this.tables.attempts} WHERE attempt_id=?`,
      [attempt_id],
    );
    if (attempt === undefined || (status === 'queued' && attempt.status !== 'intent')) return null;
    if (attempt.status === status && attempt.refusal_reason === reason) return null;
    tx.run(`UPDATE ${this.tables.attempts} SET status=?,refusal_reason=? WHERE attempt_id=?`, [
      status,
      reason,
      attempt_id,
    ]);
    const body = this.read(tx, attempt.card);
    if (body.delivery === null || body.delivery.attempt_id !== attempt_id) return null;
    body.delivery = { attempt_id, status, refusal_reason: reason };
    return this.update(tx, body, now);
  }
  private installed(sql: ReadSql): boolean {
    return (
      sql.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [this.tables.cards]) !==
      undefined
    );
  }
  observe_events(
    tx: TransactionSql,
    conversation_id: string,
    payloads: readonly ConversationEventPayload[],
  ): readonly ConversationEventPayload[] {
    const { cards, attempts, key } = this.tables;
    if (!this.installed(tx)) return [];
    const events: ConversationEventPayload[] = [];
    for (const payload of payloads) {
      const status = delivery_status(payload);
      const identity = 'sender_message_id' in payload ? payload.sender_message_id : null;
      if (status === null || identity === null) continue;
      const attempt = tx.get<{ attempt_id: string }>(
        `SELECT a.attempt_id FROM ${attempts} a JOIN ${cards} r ON r.${key}=a.${key}
        WHERE a.sender_message_id=? AND r.conversation_id=?`,
        [identity, conversation_id],
      );
      if (attempt !== undefined) {
        const event = this.settle_attempt(
          tx,
          attempt.attempt_id,
          status[0],
          status[1],
          unixepoch(tx),
        );
        if (event !== null) events.push(event);
      }
    }
    return events;
  }
  /**
   * What the chats of the sub-agents say now about the results that went there. The card stands in
   * another chat, so `observe_events` does not see it.
   */
  settled_at_subagents(sql: ReadSql): {
    conversation_id: string;
    attempt_id: string;
    settled: readonly [RequestDeliveryStatus, string | null];
  }[] {
    const { cards, attempts, key } = this.tables;
    return sql
      .all<DeliveryAttemptRow & { conversation_id: string }>(
        `SELECT a.*,r.conversation_id FROM ${attempts} a JOIN ${cards} r ON r.${key}=a.${key}
        WHERE a.status IN ('queued','uncertain') AND r.requester_kind='subagent'`,
      )
      .flatMap(({ conversation_id, attempt_id, sender_message_id, status }) => {
        const chat = chat_of_message(sql, sender_message_id);
        const settled = chat && this.receipt(sql, chat, sender_message_id);
        return settled && settled[0] !== status ? [{ conversation_id, attempt_id, settled }] : [];
      });
  }
  private receipt(
    sql: ReadSql,
    conversation_id: string,
    sender_message_id: string,
  ): readonly [RequestDeliveryStatus, string | null] | null {
    const row = sql.get<{ kind: ConversationEventKind; payload: string }>(
      `SELECT kind,payload FROM conversation_events WHERE conversation_id=?
        AND ${PROMPT_OUTCOMES}
        AND json_extract(payload,'$.sender_message_id')=? ORDER BY sequence DESC LIMIT 1`,
      [conversation_id, sender_message_id],
    );
    return row
      ? delivery_status(conversation_event_payload_from_canonical_json(row.kind, row.payload))
      : null;
  }
  /** The attempts whose message was not sent yet, oldest first. */
  unsent(sql: ReadSql): { card: string; attempt_id: string }[] {
    const { attempts, key } = this.tables;
    return sql.all(
      `SELECT ${key} AS card,attempt_id FROM ${attempts} WHERE status='intent' ORDER BY created_at,rowid`,
    );
  }
  /**
   * An attempt that never reached the chat stays, and the start sends it. An attempt from a backup
   * does not, because the agent can have heard it after the backup. `restored_at` is in seconds.
   */
  reconcile_deliveries(
    tx: TransactionSql,
    restored_at: number | null,
  ): ReadonlyMap<string, readonly ConversationEventPayload[]> {
    const { cards, attempts, key } = this.tables;
    if (!this.installed(tx)) return new Map();
    const grouped = new Map<string, ConversationEventPayload[]>();
    const waiting = tx.all<
      DeliveryAttemptRow & Pick<CardRow, 'conversation_id' | 'requester_kind'>
    >(
      `SELECT a.*,r.conversation_id,r.requester_kind FROM ${attempts} a JOIN ${cards} r ON r.${key}=a.${key}
      WHERE a.status IN ('intent','queued')`,
    );
    const now = unixepoch(tx);
    for (const attempt of waiting) {
      const { sender_message_id } = attempt;
      const is_subagent = attempt.requester_kind === 'subagent';
      const chat = is_subagent ? chat_of_message(tx, sender_message_id) : attempt.conversation_id;
      const message = chat ? message_row(tx, chat, sender_message_id) : undefined;
      const receipt = chat && this.receipt(tx, chat, sender_message_id);
      const is_restored = restored_at !== null && attempt.created_at <= restored_at;
      if (!receipt && attempt.status === 'intent' && !is_restored && message === undefined)
        continue;
      const still_waits =
        !is_restored && (message?.state === 'waiting' || message?.state === 'sending');
      const [status, reason] = receipt || [still_waits ? 'queued' : 'uncertain', null];
      const event = this.settle_attempt(tx, attempt.attempt_id, status, reason, now);
      if (event !== null) {
        const events = grouped.get(attempt.conversation_id) ?? [];
        events.push(event);
        grouped.set(attempt.conversation_id, events);
      }
    }
    return grouped;
  }
}
