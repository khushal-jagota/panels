/** The one setup that cloud computers need, and the card that asks for it in the chat. */
import type { ConnectionOperations } from '../connections/service.ts';
import { cloud_computers } from '../cloud/bound.ts';
import { is_cloud_computer } from '../cloud/data.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { current_conversation } from '../request_cards/origin.ts';
import { work_on_machine } from '../work_moves/removed_machine.ts';
import type { ConnectionCard, ConnectionCardRowBody } from '../shared/conversationView.ts';

/** The home changes often, and most changes end no setup. */
const LOOK_AGAIN_MS = 500;

type SetupCard = Extract<ConnectionCard, { type: 'cloud_setup' }>;
export interface CloudSetupRuntime {
  readonly database: Database;
  readonly changes: ChangeSignal;
  readonly cards: Pick<ConnectionOperations['cards'], 'create_once' | 'waiting' | 'correct'>;
}
/** The part of a new Ticket that its setup card needs. */
export interface NewTicket {
  readonly id: string;
  readonly title: string;
  readonly machine_id: string;
  readonly employee_backend: string;
  readonly employee_account_id: string | null;
}

export class CloudSetup {
  private readonly runtime: CloudSetupRuntime;
  private next_look: NodeJS.Timeout | null = null;
  private stop_looking: (() => void) | undefined;
  constructor(runtime: CloudSetupRuntime) {
    this.runtime = runtime;
  }
  /** The card for the chat of the agent that made this Ticket. No row if nothing is missing. */
  ask(tx: TransactionSql, ctx: RequestContext, ticket: NewTicket): ConversationEventPayload[] {
    const conversation = current_conversation(tx, ctx.principal);
    if (conversation === null || conversation !== ctx.conversationId) return [];
    if (!is_cloud_computer(tx, ticket.machine_id)) return [];
    const id = ticket.employee_account_id;
    if (!id || !this.is_missing(tx, id)) return [];
    const { payloads } = this.runtime.cards.create_once(
      tx,
      {
        ctx,
        conversation,
        account_id: null,
        card: {
          type: 'cloud_setup',
          ticket_id: ticket.id,
          ticket_title: ticket.title,
          backend_key: ticket.employee_backend,
          account_id: id,
        },
      },
      // One setup starts all Tickets of this agent.
      (card) => card.type === 'cloud_setup' && (card.account_id ?? card.backend_key) === id,
    );
    return [...payloads];
  }
  /** The card that waits for this Ticket, so that its page can answer it too. */
  waiting_card(sql: ReadSql, ticket_id: string): ConnectionCardRowBody | null {
    const waiting = this.runtime.cards.waiting(sql, 'cloud_setup');
    return waiting.find(({ body }) => body.card.ticket_id === ticket_id)?.body ?? null;
  }
  /** From now on, keeps each card at a Ticket that waits for it, and ends it when there is none. */
  start(): void {
    const look = (): void => {
      this.next_look ??= setTimeout(() => {
        this.next_look = null;
        void this.settle().catch((error: unknown) =>
          console.error('A cloud setup card was not corrected', error),
        );
      }, LOOK_AGAIN_MS).unref();
    };
    this.stop_looking = this.runtime.changes.subscribe(look);
    look();
  }
  stop(): void {
    this.stop_looking?.();
    if (this.next_look) clearTimeout(this.next_look);
  }
  async settle(): Promise<void> {
    const { database, cards } = this.runtime;
    const waiting = database.read((sql) => cards.waiting(sql, 'cloud_setup'));
    for (const { conversation_id, body } of waiting) {
      const correction = (sql: ReadSql) => this.correction(sql, conversation_id, body.card);
      if (database.read(correction) === null) continue;
      // The Ticket starts by itself, so the agent that made it needs no message.
      await cards.correct(body.card_id, correction);
    }
  }
  private is_missing(sql: ReadSql, backend_key: string): boolean {
    return cloud_computers(this.runtime.database).needs_setup(sql, backend_key);
  }
  /** Null: the card is still right. */
  private correction(sql: ReadSql, conversation_id: string, card: SetupCard) {
    if (!this.is_missing(sql, card.account_id ?? card.backend_key))
      return { state: 'connected' as const };
    const ticket = this.waiting_ticket(sql, conversation_id, card);
    if (ticket === undefined) return { state: 'canceled' as const };
    if (ticket.id === card.ticket_id) return null;
    return { card: { ...card, ticket_id: ticket.id, ticket_title: ticket.title } };
  }
  /** One card asks for all Tickets that this chat made for the same agent. Its own Ticket comes first. */
  private waiting_ticket(sql: ReadSql, conversation_id: string, card: SetupCard) {
    return sql
      .all<{ id: string; title: string; machine_id: string }>(
        `SELECT id,title,machine_id FROM tickets WHERE employee_account_id=? AND (id=? OR id IN (
           SELECT json_extract(payload,'$.ticket_id') FROM conversation_events
           WHERE conversation_id=? AND kind='ticket_created'))
         ORDER BY id<>?,created_at,id`,
        [card.account_id ?? card.backend_key, card.ticket_id, conversation_id, card.ticket_id],
      )
      .find(
        ({ id, machine_id }) =>
          is_cloud_computer(sql, machine_id) &&
          work_on_machine(sql, machine_id).some(
            (owner) => owner.kind === 'ticket' && owner.id === id,
          ),
      );
  }
}
