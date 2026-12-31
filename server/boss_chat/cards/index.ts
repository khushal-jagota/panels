/** The cards of one place: which ones go out, what they say after an answer, and what a press does. */
import { randomUUID } from 'node:crypto';
import { AttachmentUploadError } from '../../conversation/attachment_uploads/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { HttpError } from '../../core/http/errors.ts';
import { user_wrote_last_from, type LinkedAt } from '../data.ts';
import { is_command } from '../logic/commands.ts';
import { FileNotLoaded, type CardPress, type Place, type Pressed } from '../place.ts';
import { run_command } from './commands.ts';
import type {
  Answer,
  CardKind,
  CardResult,
  CardServices,
  CardSource,
  CardView,
  WaitingCard,
} from './contracts.ts';
import {
  add_card,
  cards_in,
  cards_named,
  change_card,
  known_identities,
  open_claims,
  read_card,
  type CardRow,
} from './data.ts';
import { agent_asks } from './kinds/agent_ask.ts';
import { claims_kind } from './kinds/claims.ts';
import { connection_card_kind } from './kinds/connection_card.ts';
import { held_message_kind, type SendAgain } from './kinds/held_message.ts';
import { key_kind } from './kinds/key.ts';
import { message_kind } from './kinds/message.ts';
import { not_delivered_kind } from './kinds/not_delivered.ts';
import { page_kind } from './kinds/page.ts';
import { review_kind } from './kinds/review.ts';
import { waiting_cards } from './waiting.ts';

/** Agents write all the time, and each look reads the whole Review. */
const LOOK_MS = 1000;
const UNKNOWN = 'I do not know this card any more. Look in Regular Staff.';
const FAILED = 'That did not work. Try again, or use Regular Staff.';
const NOT_WAITING_ANY = 'They do not wait any more.';
const SHOW_THEM = { id: 'show', label: 'Show them', look: 'yes' } as const;
/** The User can answer some claims, and then the rest comes again. So each list has its own identity. */
const what_waits = (identity: string) => (identity.startsWith('claims:') ? 'claims' : identity);
type AlreadyWaiting = Extract<CardSource, { kind: 'already_waiting' }>;

/** `command_prefix` stands before a word such as `stop`. */
type PlaceLink = LinkedAt & { readonly command_prefix: string };
const kinds_of = (services: CardServices, link: PlaceLink, send: SendAgain) => {
  const { place_id } = link;
  const asks = agent_asks(services);
  return {
    permission: asks,
    user_input: asks,
    connection_card: connection_card_kind(services),
    credential_request: key_kind(services),
    proposal: review_kind(services),
    message: message_kind(services, place_id),
    claims: claims_kind(services),
    page: page_kind(services, link),
    held_message: held_message_kind(services, send),
    not_delivered: not_delivered_kind(services, send),
  };
};

export class PlaceCards {
  private readonly services: CardServices;
  private readonly link: PlaceLink;
  private readonly place: Pick<Place, 'show' | 'change'>;
  private readonly kinds: ReturnType<typeof kinds_of>;
  private next_look = 0;
  /** A press takes the question away before it saves the answer, so the look waits for its end. */
  private readonly pressed = new Set<string>();

  constructor(
    services: CardServices,
    link: PlaceLink,
    place: Pick<Place, 'show' | 'change'>,
    send: SendAgain,
  ) {
    this.services = services;
    this.link = link;
    this.place = place;
    this.kinds = kinds_of(services, link, send);
  }
  /** Zero when the cards can change now. */
  wait_ms(): number {
    return Math.max(0, this.next_look - performance.now());
  }
  /** Posts or changes one card. False when nothing is left to do. */
  async step(): Promise<boolean> {
    const { database } = this.services;
    const waiting = database.read((sql) => waiting_cards(sql));
    if (waiting !== null) this.find_new(waiting);
    const change = database.read((sql) => this.next_change(sql, waiting));
    if (change === null) {
      this.next_look = performance.now() + LOOK_MS;
      return false;
    }
    const { row, result } = change;
    if (result === null) await this.show(row);
    else {
      const { text, final, buttons = [] } = result;
      if (row.handle !== null) await this.place.change(row.handle, text, buttons);
      this.save((tx) =>
        change_card(tx, row.card_id, {
          result: text,
          state: final || row.state === 'wanted' ? 'settled' : row.state,
        }),
      );
    }
    return true;
  }
  /** A card that did not come from Review, such as a permission that The Boss changed. */
  want(tx: TransactionSql, identity: string, source: CardSource): void {
    add_card(tx, this.link.place_id, { identity, source, state: 'wanted' });
  }
  async press({ card_id, button_id, values }: CardPress): Promise<Pressed> {
    const { database } = this.services;
    const { row, result } = database.read((sql) => {
      const found = read_card(sql, this.link.place_id, card_id);
      return { row: found, result: found && this.result(sql, found, null) };
    });
    this.next_look = 0;
    if (!row) return { notice: UNKNOWN };
    const can_go_on = result?.buttons?.some(({ id }) => id === button_id) ?? false;
    const is_settled = row.state === 'answered' || row.state === 'settled' || result !== null;
    if (is_settled && !can_go_on)
      return { notice: `This is settled already. ${row.result ?? result?.text ?? ''}`.trim() };
    const { source } = row;
    if (source.kind === 'already_waiting') return this.show_waiting(source);
    this.pressed.add(card_id);
    return await this.told(row, () => this.kind(source).press(source, button_id, values)).finally(
      () => {
        this.pressed.delete(card_id);
        this.next_look = 0;
      },
    );
  }
  /** Null when there is no such command. */
  async command(name: string): Promise<Exclude<Pressed, { form: unknown }> | null> {
    if (!is_command(name) || name === 'queue' || name === 'now') return null;
    this.next_look = 0;
    const told = await this.told(null, () => run_command(this.services, name));
    return told !== 'done' && 'form' in told ? 'done' : told;
  }
  /** Saves what an answer changes, or gives the fault as words. */
  private async told(row: CardRow | null, work: () => Promise<Answer>): Promise<Pressed> {
    let answer: Answer;
    try {
      answer = await work();
    } catch (error) {
      if (
        error instanceof PlannerError ||
        error instanceof HttpError ||
        error instanceof AttachmentUploadError ||
        error instanceof FileNotLoaded
      )
        return { notice: error.message };
      console.error('An answer from a place failed', error);
      return { notice: FAILED };
    }
    if (answer === 'done' || 'form' in answer || 'notice' in answer) return answer;
    const { answered, open = [] } = answer;
    this.save((tx) => {
      for (const source of open) this.want(tx, `${source.kind}:${randomUUID()}`, source);
      if (row && answered !== undefined)
        change_card(tx, row.card_id, { state: 'answered', result: answered });
    });
    return 'done';
  }

  /** Each kind reads only its own source, which TypeScript cannot follow through the table. */
  private kind(source: Exclude<CardSource, AlreadyWaiting>): CardKind<CardSource> {
    return this.kinds[source.kind] as CardKind<CardSource>;
  }
  private save(change: (tx: TransactionSql) => void): void {
    this.services.database.write(change, { changeSignal: 'silent' });
  }
  /**
   * A card goes where the User wrote last before it came. The cards that waited before the User
   * wrote from here do not all go out. One line counts them.
   */
  private find_new(waiting: readonly WaitingCard[]): void {
    const { database } = this.services;
    const { place_id } = this.link;
    const { direct, older } = database.read((sql) => {
      const known = known_identities(sql, place_id);
      const unknown = waiting.filter(({ identity, source }) =>
        source.kind === 'claims'
          ? !open_claims(sql, place_id, source.newest)
          : !known.has(identity),
      );
      const from_here = (before?: number) => user_wrote_last_from(sql, this.link, before);
      const direct = unknown.filter(({ waiting_since }) => from_here(waiting_since));
      return {
        direct,
        older: from_here() ? unknown.filter((card) => !direct.includes(card)) : [],
      };
    });
    if (!direct.length && !older.length) return;
    this.save((tx) => {
      const add = ({ identity, source }: WaitingCard, state: 'announced' | 'wanted') => {
        const own = source.kind === 'claims' ? `${identity}:${randomUUID()}` : identity;
        add_card(tx, place_id, { identity: own, source, state });
        return own;
      };
      const identities = older.map((card) => add(card, 'announced'));
      if (identities.length)
        this.want(tx, `already_waiting:${randomUUID()}`, { kind: 'already_waiting', identities });
      for (const card of direct) add(card, 'wanted');
    });
  }
  private next_change(
    sql: ReadSql,
    waiting: readonly WaitingCard[] | null,
  ): { row: CardRow; result: CardResult | null } | null {
    const { place_id } = this.link;
    const [answered] = cards_in(sql, place_id, 'answered');
    if (answered) return { row: answered, result: { text: answered.result!, final: true } };
    for (const row of cards_in(sql, place_id, 'posted')) {
      if (this.pressed.has(row.card_id)) continue;
      const result = this.result(sql, row, waiting);
      if (result && (result.text !== row.result || result.final)) return { row, result };
    }
    const [row] = cards_in(sql, place_id, 'wanted');
    return row ? { row, result: this.result(sql, row, waiting) } : null;
  }
  private result(
    sql: ReadSql,
    { source }: CardRow,
    waiting: readonly WaitingCard[] | null,
  ): CardResult | null {
    if (source.kind !== 'already_waiting') return this.kind(source).result(sql, source);
    const rows = cards_named(sql, this.link.place_id, source.identities);
    if (rows.every(({ state }) => state !== 'announced'))
      return {
        text: rows.some(({ state, handle }) => state === 'wanted' || handle !== null)
          ? 'Here they are.'
          : NOT_WAITING_ANY,
        final: true,
      };
    const announced = new Set(source.identities.map(what_waits));
    const waits = waiting?.some(({ identity }) => announced.has(what_waits(identity))) ?? true;
    return waits ? null : { text: NOT_WAITING_ANY, final: true };
  }
  private async show(row: CardRow): Promise<void> {
    const { ends = false, ...card } = await this.view(row.source);
    const handle = await this.place.show({ id: row.card_id, ...card });
    const state = handle === null || ends ? 'settled' : 'posted';
    this.save((tx) => change_card(tx, row.card_id, { handle, state }));
  }
  private async view(source: CardSource): Promise<CardView> {
    if (source.kind !== 'already_waiting') return this.kind(source).view(source);
    const count = source.identities.length;
    return {
      text: count === 1 ? '1 card already waits.' : `${count} cards already wait.`,
      files: [],
      buttons: [SHOW_THEM],
      link: null,
    };
  }
  private show_waiting({ identities }: AlreadyWaiting): Pressed {
    const { database } = this.services;
    const { waiting, rows } = database.read((sql) => ({
      waiting: waiting_cards(sql),
      rows: cards_named(sql, this.link.place_id, identities),
    }));
    if (waiting === null) return { notice: FAILED };
    const waits = new Set(waiting.map(({ identity }) => what_waits(identity)));
    this.save((tx) => {
      for (const { card_id, identity, state } of rows)
        if (state === 'announced')
          change_card(tx, card_id, {
            state: waits.has(what_waits(identity)) ? 'wanted' : 'settled',
          });
    });
    return 'done';
  }
}
