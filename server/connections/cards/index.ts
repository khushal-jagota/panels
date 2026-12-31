import { randomUUID } from 'node:crypto';
import type { EventMutation } from '../../conversation/record/contracts.ts';
import { has_user_rights } from '../../core/authority/user_rights.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { RequestCardOperations } from '../../request_cards/service.ts';
import type { RequestCardRuntime } from '../../request_cards/service.ts';
import type { ConnectionCard, ConnectionCardRowBody } from '../../shared/conversationView.ts';
import { asking_subagent } from '../../agent_identity/subagents.ts';
import { NO_ANSWER_MESSAGE } from '../contracts.ts';
import {
  connection_cards,
  insert_card,
  open_cards,
  pending_cards,
  pending_sign_ins,
  untold_unknown_cards,
} from './data.ts';
import type { PendingSignIn } from './data.ts';
import { card_words } from './logic/card_words.ts';
import { published_attention } from '../../conversation/publication/persistence.ts';

/** The value is the prompt to send, or null if the agent hears nothing. */
export type CardMutation = EventMutation<string | null>;
export interface WaitingCard<Type extends ConnectionCard['type']> {
  readonly conversation_id: string;
  readonly body: ConnectionCardRowBody & { card: Extract<ConnectionCard, { type: Type }> };
}
interface NewCard {
  ctx: RequestContext;
  conversation: string;
  account_id: string | null;
  card: ConnectionCard;
}

/** The cards of connected services in a chat, and the message that tells the agent the result. */
export class ConnectionCards extends RequestCardOperations<ConnectionCardRowBody> {
  constructor(runtime: RequestCardRuntime) {
    super(runtime, connection_cards, 'Regular Staff connection result');
  }

  async record<T>(
    conversation: string,
    work: (tx: TransactionSql) => EventMutation<T>,
  ): Promise<T> {
    return await this.shield_operation(() =>
      this.runtime.core.record_events_transaction(conversation, work),
    );
  }
  create(
    tx: TransactionSql,
    { ctx, conversation, account_id, card }: NewCard,
    state: ConnectionCardRowBody['state'],
  ): EventMutation<string> {
    const subagent = asking_subagent(tx, ctx);
    const body: ConnectionCardRowBody = {
      kind: 'connection_card',
      card_id: randomUUID(),
      card,
      ...(subagent && { subagent }),
      words: card_words({ card, state, ...(subagent && { subagent }) }),
      state,
      delivery: null,
    };
    insert_card(tx, body, {
      conversation_id: conversation,
      requester_kind: ctx.principal.kind,
      requester_id: ctx.principal.id,
      account_id,
      created_at: this.runtime.now(),
    });
    return { value: body.card_id, payloads: [connection_cards.tables.event(body)] };
  }
  /** Gives the card that already waits for the same thing in this conversation, or a new one. */
  create_once(
    tx: TransactionSql,
    wanted: NewCard,
    is_same: (card: ConnectionCard) => boolean,
  ): EventMutation<string> {
    const waiting = pending_cards(tx, wanted.conversation).find(
      (other) =>
        other.requester_id === wanted.ctx.principal.id &&
        is_same(connection_cards.tables.decode(JSON.parse(other.body)).card),
    );
    if (waiting) return { value: waiting.card_id, payloads: [] };
    return this.create(tx, wanted, 'pending');
  }
  async change(
    card_id: string,
    work: (tx: TransactionSql, body: ConnectionCardRowBody) => CardMutation,
  ): Promise<ConnectionCardRowBody> {
    const { database, core } = this.runtime;
    const { conversation_id } = database.read((sql) => connection_cards.row(sql, card_id));
    return await this.shield_operation(async () => {
      const attempt = await core.record_events_transaction(conversation_id, (tx) =>
        work(tx, connection_cards.read(tx, card_id)),
      );
      return await this.dispatch(card_id, attempt);
    });
  }
  /** Every card of this kind that waits for a person. */
  waiting<Type extends ConnectionCard['type']>(sql: ReadSql, type: Type): WaitingCard<Type>[] {
    return pending_cards(sql)
      .map(({ conversation_id, body }) => ({
        conversation_id,
        body: connection_cards.tables.decode(JSON.parse(body)),
      }))
      .filter((waiting): waiting is WaitingCard<Type> => waiting.body.card.type === type);
  }
  /** Every question of the program of this sub-agent, with and without an answer. */
  subagent_asks(
    sql: ReadSql,
    conversation_id: string,
    requester_id: string,
  ): WaitingCard<'subagent_ask'>[] {
    return sql
      .all<{ body: string }>(
        `SELECT body FROM connection_cards WHERE conversation_id=?
          AND requester_kind='subagent' AND requester_id=?
          AND json_extract(body,'$.card.type')='subagent_ask' ORDER BY created_at,card_id`,
        [conversation_id, requester_id],
      )
      .map(({ body }) => ({
        conversation_id,
        body: connection_cards.tables.decode(
          JSON.parse(body),
        ) as WaitingCard<'subagent_ask'>['body'],
      }));
  }
  /** Changes or ends a card that no person answered. The agent hears nothing. */
  async correct(
    card_id: string,
    correction: (sql: ReadSql) => Partial<Pick<ConnectionCardRowBody, 'card' | 'state'>> | null,
  ): Promise<void> {
    await this.change(card_id, (tx, body) => {
      const corrected = body.state === 'pending' ? correction(tx) : null;
      if (corrected === null) return { value: null, payloads: [] };
      Object.assign(body, corrected);
      return { value: null, payloads: [connection_cards.update(tx, body, this.runtime.now())] };
    });
  }
  /** Ends the cards of one sub-agent, or of all, that still wait. The sub-agents hear nothing. */
  async cancel_those_of_subagents(
    conversation_id: string,
    one: string | null = null,
  ): Promise<void> {
    const waiting = this.runtime.database
      .read((sql) => pending_cards(sql, conversation_id))
      .filter(
        ({ requester_kind, requester_id }) =>
          requester_kind === 'subagent' && (one === null || requester_id === one),
      );
    await Promise.all(
      waiting.map(({ card_id }) => this.correct(card_id, () => ({ state: 'canceled' }))),
    );
  }
  /** The cards of sub-agents show what became of their messages in the chats of the sub-agents. */
  async settle_deliveries_of_subagents(): Promise<void> {
    const { database, now } = this.runtime;
    const all = database.read((sql) => connection_cards.settled_at_subagents(sql));
    for (const { conversation_id, attempt_id, settled } of all)
      await this.record(conversation_id, (tx) => {
        const event = connection_cards.settle_attempt(tx, attempt_id, ...settled, now());
        return { value: null, payloads: event === null ? [] : [event] };
      });
  }
  tell_agent(tx: TransactionSql, body: ConnectionCardRowBody, message: string): CardMutation {
    return this.send(tx, body, `${card_title(body.card)} (card ${body.card_id}). ${message}`);
  }
  private send(tx: TransactionSql, body: ConnectionCardRowBody, prompt: string): CardMutation {
    const attempt_id = randomUUID();
    const now = this.runtime.now();
    connection_cards.add_attempt(tx, body, {
      attempt_id,
      sender_message_id: 'connection-card:' + attempt_id,
      prompt,
      now,
    });
    return { value: attempt_id, payloads: [connection_cards.update(tx, body, now)] };
  }
  async retry_delivery(card_id: string): Promise<ConnectionCardRowBody> {
    return await this.change(card_id, (tx, body) =>
      body.delivery?.status === 'refused'
        ? this.send(tx, body, connection_cards.attempt(tx, body.delivery.attempt_id)!.prompt)
        : { value: null, payloads: [] },
    );
  }
  /** The full result of an allowed action, for the agent that asked. */
  result(ctx: RequestContext, card_id: string): unknown {
    return this.runtime.database.read((sql) => {
      const row = connection_cards.row(sql, card_id);
      const asked =
        ctx.principal.kind === 'subagent'
          ? row.requester_id === ctx.principal.id
          : row.conversation_id === ctx.conversationId;
      if (!has_user_rights(ctx.principal) && !asked)
        throw new PlannerError(
          'agent_forbidden',
          'Only the agent that asked can read this result.',
        );
      const body = connection_cards.read(sql, card_id);
      return {
        card_id,
        state: body.state,
        outcome: body.card.type === 'action' ? body.card.outcome : null,
        result: row.result === null ? null : (JSON.parse(row.result) as unknown),
      };
    });
  }
  /**
   * Ends cards that must not lead to an action now, and tells their agents. Such a card waits, or
   * its agent did not use its "Allow once" yet.
   */
  async close(
    applies: (card: ConnectionCard, created_at: number) => boolean,
    message: string,
    end: (body: ConnectionCardRowBody) => void,
  ): Promise<void> {
    for (const row of this.runtime.database.read((sql) => open_cards(sql))) {
      if (!applies(connection_cards.tables.decode(JSON.parse(row.body)).card, row.created_at))
        continue;
      await this.change(row.card_id, (tx, body) => {
        if (!open_cards(tx).some(({ card_id }) => card_id === row.card_id))
          return { value: null, payloads: [] };
        end(body);
        return this.tell_agent(tx, body, message);
      });
    }
  }
  /**
   * One answer ends the sign-in for every chat that waits for it. The chat with the row in Review
   * ends last, so that no other chat gets the row for a moment.
   */
  async end_sign_ins(
    is_same: (card: PendingSignIn) => boolean,
    message: string,
    end: (body: ConnectionCardRowBody) => void,
  ): Promise<void> {
    const { database, core } = this.runtime;
    const next = (
      sql: ReadSql,
      failed: ReadonlyMap<string, unknown>,
    ): PendingSignIn | undefined => {
      const same = pending_sign_ins(sql).filter(
        (card) => !failed.has(card.card_id) && is_same(card),
      );
      const published = published_attention(
        sql,
        same.map(({ conversation_id }) => conversation_id),
      );
      const has_row = ({ card_id, conversation_id }: PendingSignIn) =>
        published.get(conversation_id)?.review_sign_ins.some((shown) => shown.card_id === card_id);
      return same.find((card) => !has_row(card)) ?? same[0];
    };
    await this.shield_operation(async () => {
      const ended: { card: string; attempt_id: string | null }[] = [];
      const failed = new Map<string, unknown>();
      for (;;) {
        const card = database.read((sql) => next(sql, failed));
        if (!card) break;
        const { card_id } = card;
        try {
          const attempt_id = await core.record_events_transaction(card.conversation_id, (tx) => {
            const body = connection_cards.read(tx, card_id);
            if (body.state !== 'pending') return { value: null, payloads: [] };
            end(body);
            return this.tell_agent(tx, body, message);
          });
          ended.push({ card: card_id, attempt_id });
        } catch (error) {
          failed.set(card_id, error);
        }
      }
      // After the last card, because an agent that hears it can ask again at once.
      await this.dispatch_each(ended);
      const [error, ...others] = failed.values();
      for (const other of others) console.error('a card of a sign-in did not end', other);
      if (error !== undefined) throw error;
    });
  }
  async close_for_account(account_id: string, message: string): Promise<void> {
    // The script still waits, so it gets a new card that shows the accounts of that moment.
    for (const { body } of this.runtime.database.read((sql) => this.waiting(sql, 'command')))
      if (body.card.accounts.some((account) => account.account_id === account_id))
        await this.correct(body.card_id, () => ({ state: 'canceled' }));
    await this.close(
      (card) => 'account_id' in card && card.type !== 'sign_in' && card.account_id === account_id,
      message,
      (body) => (body.state = 'canceled'),
    );
  }
  /** The person can have answered after the backup, so an answer now can do the same thing twice. */
  async close_after_restore(restored_at: number): Promise<void> {
    await this.close(
      (card, created_at) =>
        !['sign_in', 'cloud_setup', 'command', 'subagent_ask'].includes(card.type) &&
        created_at <= restored_at,
      'Regular Staff went back to a backup, so this request ended. It can have happened after the backup. Look at the service before you ask again.',
      (body) => (body.state = 'canceled'),
    );
  }
  /** After a stop in the middle of an action, its agent must hear that nobody knows the outcome. */
  async tell_unknown_outcomes(): Promise<void> {
    for (const { card_id } of this.runtime.database.read((sql) => untold_unknown_cards(sql)))
      await this.change(card_id, (tx, body) =>
        this.tell_agent(tx, body, `The User allowed this. ${NO_ANSWER_MESSAGE}`),
      );
  }
}

function card_title(card: ConnectionCard): string {
  switch (card.type) {
    case 'sign_in':
      return `Sign-in for ${card.service_name}`;
    case 'action':
      return `${card.service_name}: ${card.tool ?? 'direct request'}`;
    case 'script':
      return `${card.service_name}: script ${card.script_name}`;
    case 'permission_change':
      return `Permissions of ${card.service_name}`;
    case 'cloud_setup':
      return `Cloud computers for “${card.ticket_title}”`;
    case 'command':
      return `Approval of “${card.name}”`;
    case 'subagent_ask':
      return card.title;
  }
}
