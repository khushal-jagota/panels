/** The one setup that cloud computers need, and the card that asks for it in the chat. */
import { connection_cards, pending_cards } from '../connections/cards/data.ts';
import type { ConnectionCards } from '../connections/cards/index.ts';
import { cloud_computers } from '../cloud/bound.ts';
import { is_cloud_computer } from '../cloud/data.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { current_conversation } from '../request_cards/origin.ts';
import type { ConnectionCardRowBody } from '../shared/conversationView.ts';

/** The home changes often, and most changes end no setup. */
const LOOK_AGAIN_MS = 500;

export interface CloudSetupRuntime {
  readonly database: Database;
  readonly changes: ChangeSignal;
  readonly cards: Pick<ConnectionCards, 'create_once' | 'change'>;
  now(): number;
}
/** The part of a new Ticket that its setup card needs. */
export interface NewTicket {
  readonly id: string;
  readonly title: string;
  readonly machine_id: string;
  readonly employee_backend: string;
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
    if (!this.is_missing(tx, ticket.employee_backend)) return [];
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
        },
      },
      // One setup starts all Tickets of this agent.
      (card) => card.type === 'cloud_setup' && card.backend_key === ticket.employee_backend,
    );
    return [...payloads];
  }
  /** The card that waits for this Ticket, so that its page can answer it too. */
  waiting_card(sql: ReadSql, ticket_id: string): ConnectionCardRowBody | null {
    return waiting(sql).find(({ card }) => card.ticket_id === ticket_id) ?? null;
  }
  /** From now on, ends each card whose setup is finished, or whose Ticket does not wait for the cloud now. */
  start(): void {
    const look = (): void => {
      this.next_look ??= setTimeout(() => {
        this.next_look = null;
        void this.settle().catch((error: unknown) =>
          console.error('A cloud setup card was not ended', error),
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
    const { database, cards, now } = this.runtime;
    for (const { card_id } of database.read(waiting)) {
      if (database.read((sql) => this.end_of(sql, card_id)) === null) continue;
      await cards.change(card_id, (tx, body) => {
        const state = this.end_of(tx, card_id);
        if (state === null) return { value: null, payloads: [] };
        // The Ticket starts by itself, so the agent that made it needs no message.
        body.state = state;
        return { value: null, payloads: [connection_cards.update(tx, body, now())] };
      });
    }
  }
  private is_missing(sql: ReadSql, backend_key: string): boolean {
    return cloud_computers(this.runtime.database).needs_setup(sql, backend_key);
  }
  /** Null: the card still waits, or a person answered it. */
  private end_of(sql: ReadSql, card_id: string): 'connected' | 'canceled' | null {
    const { state, card } = connection_cards.read(sql, card_id);
    if (state !== 'pending' || card.type !== 'cloud_setup') return null;
    if (!this.is_missing(sql, card.backend_key)) return 'connected';
    const ticket = sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [
      card.ticket_id,
    ]);
    return ticket && is_cloud_computer(sql, ticket.machine_id) ? null : 'canceled';
  }
}

type SetupCard = Extract<ConnectionCardRowBody['card'], { type: 'cloud_setup' }>;
type SetupBody = ConnectionCardRowBody & { card: SetupCard };
const waiting = (sql: ReadSql): SetupBody[] =>
  pending_cards(sql)
    .map((row) => connection_cards.tables.decode(JSON.parse(row.body)))
    .filter((body): body is SetupBody => body.card.type === 'cloud_setup');
