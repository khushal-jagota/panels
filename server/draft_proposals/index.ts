/**
 * A proposal that is a message ready to go out. The door for drafts in Connections sends it. This
 * part joins the draft to its Ticket: a sent draft approves the proposal, and nothing else does.
 */
import { randomUUID } from 'node:crypto';
import { OWNER, PlannerError } from '../core/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import type { DraftProposalView, EarlierMessage } from '../shared/draftProposal.ts';
import { apply } from '../tickets/core/apply.ts';
import { validate_request } from '../tickets/data/decision_messages.ts';
import { read_ticket } from '../tickets/data/index.ts';
import type { Ticket } from '../tickets/contracts.ts';
import {
  draft_for_ticket,
  draft_of,
  drop_unused_drafts,
  sent_proposals,
  show_next_draft,
} from './filing.ts';
import type { DraftOutcome } from './filing.ts';
import { view_of } from './views/index.ts';

/** What the User looked at when they pressed. A press on anything older does nothing. */
export interface Press {
  readonly card_id: string;
  readonly proposal_id: number;
  readonly message: string | null;
}
/** An old screen can show the same draft in an earlier state, so a press on Send names that too. */
export type SendPress = Press & { readonly state: 'waits' | 'failed' };
type Doors = Pick<ConnectionOperations, 'drafts' | 'read_for_draft'>;

const changed = () =>
  new PlannerError('stale_claim', 'This proposal changed. Look at it again before you send.');

export class DraftProposals {
  private readonly database: Database;
  private readonly doors: Doors;
  private readonly now: () => number;
  constructor(database: Database, doors: Doors, now: () => number) {
    this.database = database;
    this.doors = doors;
    this.now = now;
  }

  show(ticket_id: string, card_id: string): DraftProposalView {
    const draft = this.database.read((sql) => draft_for_ticket(sql, ticket_id, card_id));
    const content = view_of(draft)?.read(draft);
    if (!content || typeof content === 'string')
      throw new PlannerError('not_found', 'This proposal has no message to send.');
    const { state, reason, sent_at, account_id: id, service, service_name } = draft;
    const block =
      state === 'waits' || state === 'failed' ? this.doors.drafts.block(draft.card_id) : null;
    return {
      ...{ card_id: draft.card_id, state, reason, sent_at, block, content },
      account: { id, service, service_name },
    };
  }
  /** Null when the service does not give it. The card then says only that this is a reply. */
  async earlier(ticket_id: string, card_id: string): Promise<EarlierMessage | null> {
    const draft = this.database.read((sql) => draft_for_ticket(sql, ticket_id, card_id));
    const { earlier } = view_of(draft) ?? {};
    const request = earlier?.request(draft);
    if (!request) return null;
    const answer = await this.doors.read_for_draft({ account_id: draft.account_id, ...request });
    return earlier!.read(answer);
  }

  /** Returns when "sending" is saved. The approval follows when the service answered. */
  async send(ctx: RequestContext, ticket_id: string, press: SendPress): Promise<void> {
    const { drafts } = this.doors;
    this.require_user(ctx);
    // The approval comes after the sending, so a bad note must stop here.
    validate_request(press.message, press.proposal_id);
    const { state } = this.database.read((sql) => this.pressed(sql, ticket_id, press));
    if (state !== press.state) throw changed();
    let { card_id } = press;
    if (state === 'failed') {
      // While it cannot go out, the card keeps saying what happened to the last one.
      const block = drafts.block(card_id);
      if (block) throw new PlannerError('validation', block.reason);
      card_id = this.database.write((tx) => this.repeat(tx, ticket_id, press));
    }
    const { ended } = await drafts.send_draft(ctx, card_id, (tx) => {
      this.pressed(tx, ticket_id, { ...press, card_id });
    });
    void ended
      .then(({ state }) => {
        if (state === 'sent') this.approve(ticket_id, card_id, 'sent', press.message);
      })
      .catch((error: unknown) => console.error('a sent draft was not approved', card_id, error));
  }
  /** Nobody knows if it went out, and the User looked in their mail. */
  say_what_happened(
    ctx: RequestContext,
    ticket_id: string,
    press: Press & { went_out: boolean },
  ): void {
    this.require_user(ctx);
    this.database.write((tx) => {
      if (this.pressed(tx, ticket_id, press).state !== 'unknown') throw changed();
      if (!press.went_out) return void this.repeat(tx, ticket_id, press);
      this.approve_in(tx, ticket_id, press.card_id, 'said_sent', press.message);
    });
  }
  /** The home can stop between the answer of the service and the approval. */
  after_start(): void {
    for (const { ticket_id, field } of this.database.read(sent_proposals)) {
      const { card_id } = this.database.read((sql) => draft_of(sql, ticket_id, field))!;
      this.approve(ticket_id, card_id, 'sent', null);
    }
    this.database.write((tx) => drop_unused_drafts(tx, this.now()));
  }

  private require_user(ctx: RequestContext): void {
    if (ctx.principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can send this.');
  }
  private pressed(
    sql: Parameters<typeof draft_of>[0],
    ticket_id: string,
    { card_id, proposal_id }: Pick<Press, 'card_id' | 'proposal_id'>,
  ) {
    const ticket = read_ticket(sql, ticket_id);
    const draft = this.waiting_draft(sql, ticket);
    if (draft?.card_id !== card_id || ticket.proposal_id !== proposal_id) throw changed();
    return draft;
  }
  private waiting_draft(sql: Parameters<typeof draft_of>[0], ticket: Ticket) {
    return ticket.pending_proposal && draft_of(sql, ticket.id, ticket.pending_proposal.field);
  }
  private repeat(tx: TransactionSql, ticket_id: string, press: Press): string {
    this.pressed(tx, ticket_id, press);
    const { card_id } = this.doors.drafts.repeat_draft(tx, press.card_id);
    show_next_draft(tx, ticket_id, read_ticket(tx, ticket_id).pending_proposal!.field, card_id);
    return card_id;
  }
  private approve(
    ticket_id: string,
    card_id: string,
    outcome: DraftOutcome,
    message: string | null,
  ): void {
    this.database.write((tx) => this.approve_in(tx, ticket_id, card_id, outcome, message));
  }
  private approve_in(
    tx: TransactionSql,
    ticket_id: string,
    card_id: string,
    outcome: DraftOutcome,
    message: string | null,
  ): void {
    // Deleted while it went out.
    if (!tx.get('SELECT 1 FROM tickets WHERE id=?', [ticket_id])) return;
    const ticket = read_ticket(tx, ticket_id);
    if (this.waiting_draft(tx, ticket)?.card_id !== card_id) return;
    const { receipt } = apply(
      tx,
      'decide',
      ticket_id,
      randomUUID(),
      {
        decision: 'approve',
        field: ticket.pending_proposal!.field,
        proposal_id: ticket.proposal_id,
        ...(message ? { message } : {}),
      },
      OWNER,
      this.now(),
      undefined,
      outcome,
    );
    if (receipt?.outcome !== 'applied')
      throw new Error(`the approval of a sent draft was refused: ${receipt?.error?.message}`);
  }
}
