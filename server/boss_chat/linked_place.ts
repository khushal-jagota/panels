/** One place: its messages go to The Boss, and the answers go out one at a time. */
import { randomUUID } from 'node:crypto';
import { AttachmentUploadError } from '../conversation/attachment_uploads/contracts.ts';
import { sender_event } from '../conversation/record/data/sender.ts';
import { CHIEF } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { owner_time_zone } from '../attention/actions.ts';
import { owner_send_outcome } from '../message_delivery/owner_sends.ts';
import type { CardServices, CardSource } from './cards/contracts.ts';
import { PlaceCards } from './cards/index.ts';
import { live_line, paragraphs } from './cards/logic.ts';
import { message_content, type Content } from './content.ts';
import {
  current_conversation,
  edits_of,
  is_still_uncertain,
  move_position,
  next_choice,
  next_conversation,
  next_event,
  read_place,
  restore_is_told,
  save_choice,
  save_restore,
  save_text,
  unsent_answer,
  user_wrote_last_from,
  was_dropped_by_reset,
  words_of_message,
  type BossEvent,
  type PlaceRow,
  type Position,
} from './data.ts';
import { boss_url, failed_line, REFUSED, restore_line } from './logic/lines.ts';
import {
  FileNotLoaded,
  type CardPress,
  type Place,
  type PlaceCommand,
  type PlaceMessage,
  type Pressed,
  type Saved,
  type Taken,
} from './place.ts';
import { send_words, type OwnerWords } from './send.ts';

export interface PlaceMaker {
  /** The place starts the ID of each message with this and a colon. */
  readonly id: string;
  /** The Boss reads this name beside a message from here. */
  readonly name: string;
  /** It stands before a word such as `stop`. */
  readonly command_prefix: string;
  make(saved: Saved): Place;
}
/** `core` holds the conversations, so its gate is the gate of the home. */
export type BossChatServices = CardServices;
interface SendOptions {
  readonly mode?: OwnerWords['mode'];
  readonly reconciles_sequence?: number;
}
type Commanded = Awaited<ReturnType<Parameters<Place['open']>[0]['command']>>;
interface Step {
  /** Null when there is nothing to post. */
  readonly post: { readonly id: string; read(): Promise<Posted> } | null;
  done(): void;
}
type Posted = Pick<Content, 'text' | 'files'>;

export class LinkedPlace {
  private readonly services: BossChatServices;
  private readonly maker: PlaceMaker;
  private readonly place: Place;
  private wanted_open = false;
  private is_open = false;
  private closing: Promise<void> = Promise.resolve();
  private carrying: Promise<void> | null = null;
  private more = false;
  private readonly takes = new Set<Promise<unknown>>();
  private linked_cards: { readonly linked_at: number; readonly cards: PlaceCards } | null = null;
  private card_timer: NodeJS.Timeout | undefined;

  constructor(services: BossChatServices, maker: PlaceMaker) {
    this.services = services;
    this.maker = maker;
    const { database, core, clock } = services;
    this.place = maker.make({
      read: () => database.read((sql) => read_place(sql, maker.id)?.saved_text ?? null),
      write: (value) =>
        core.write_admission.lease('write', (admitted) => {
          if (!admitted) throw core.write_admission.refusal();
          database.write((tx) => save_text(tx, maker.id, value, clock.nowUnix()));
        }),
    });
  }
  restored(restored_at: number): void {
    this.services.database.write((tx) => save_restore(tx, this.maker.id, restored_at));
  }
  open(): void {
    this.wanted_open = true;
    void this.closing
      .then(() => {
        if (!this.wanted_open || this.is_open) return;
        this.is_open = true;
        this.place.open({
          take: (message) => this.take(message),
          press: (press) => this.press(press),
          command: (command) => this.command(command),
          not_before: this.services.database.read(
            (sql) => read_place(sql, this.maker.id)?.restored_at ?? null,
          ),
        });
        this.carry();
      })
      .catch((error: unknown) => {
        this.is_open = false;
        console.error(`${this.maker.name} did not open`, error);
      });
  }
  close(): void {
    this.wanted_open = false;
    if (!this.is_open) return;
    this.is_open = false;
    clearTimeout(this.card_timer);
    this.closing = this.place.close().catch((error: unknown) => {
      console.error(`${this.maker.name} did not close`, error);
    });
  }
  async settled(): Promise<void> {
    await Promise.allSettled([this.closing, this.carrying, ...this.takes]);
  }

  // ---- To The Boss ---------------------------------------------------------------------------

  private take(message: PlaceMessage, options?: SendOptions): Promise<Taken> {
    const { write_admission } = this.services.core;
    // The door saves a refusal at a closed gate, so the lease comes before the door.
    return this.tracked(
      write_admission.lease('send', async (admitted) => {
        if (!admitted) throw write_admission.refusal();
        const known = this.taken_or_refused(message.id);
        if (known !== null) return known;
        const words = this.new_words(message);
        if (words === null) return 'taken';
        let failure: unknown = new Error('The Boss did not take the message');
        try {
          await this.send({ ...message, text: words }, options);
        } catch (error) {
          failure = error;
        }
        const outcome = this.taken_or_refused(message.id);
        if (outcome !== null) return outcome;
        if (failure instanceof FileNotLoaded || failure instanceof AttachmentUploadError)
          return { not_taken: failure.message };
        throw failure;
      }),
    );
  }
  private press(press: CardPress): Promise<Pressed> {
    return this.with_cards((cards) => cards.press(press));
  }
  private async command({ name, message }: PlaceCommand): Promise<Commanded> {
    if (name === 'queue' || name === 'now') {
      if (!message.text.trim() && !message.files?.length)
        return { notice: `Write your message after \`${this.maker.command_prefix}${name}\`.` };
      const mode = name === 'queue' ? 'queue' : 'send_now';
      const taken = await this.take(message, { mode });
      if (taken === 'taken') return 'done';
      return { notice: taken === 'refused' ? REFUSED : taken.not_taken };
    }
    // With more words after it, it is a message.
    return message.text.trim() ? null : this.with_cards((cards) => cards.command(name));
  }
  private with_cards<Result>(
    work: (cards: PlaceCards) => Promise<Result>,
  ): Promise<Result | { notice: string }> {
    const { write_admission } = this.services.core;
    return this.tracked(
      write_admission.lease('send', async (admitted) => {
        if (!admitted) throw write_admission.refusal();
        const cards = this.cards();
        if (cards === null) return { notice: 'This chat is not connected any more.' };
        const result = await work(cards);
        this.carry();
        return result;
      }),
    );
  }
  private tracked<Result>(work: Promise<Result>): Promise<Result> {
    this.takes.add(work);
    const forget = () => this.takes.delete(work);
    work.then(forget, forget);
    return work;
  }
  /** Null for an edit that left the text as it was, such as a link that got its preview. */
  private new_words({ text, edit_of }: PlaceMessage): string | null {
    if (edit_of === undefined) return text;
    const { database } = this.services;
    const saved = owner_send_outcome(database, CHIEF_TARGET, edit_of);
    if (saved === null || saved.outcome === 'refused') return text;
    const last_id = database.read((sql) => edits_of(sql, edit_of).at(-1)) ?? edit_of;
    const at =
      owner_send_outcome(database, CHIEF_TARGET, last_id)?.conversation_id ?? saved.conversation_id;
    const last = at && database.read((sql) => words_of_message(sql, at, last_id));
    return last === text || last === EDITED + text ? null : EDITED + text;
  }
  /** Null when home has nothing saved for this ID. */
  private taken_or_refused(message_id: string): 'taken' | 'refused' | null {
    const { database } = this.services;
    const saved = owner_send_outcome(database, CHIEF_TARGET, message_id);
    if (saved?.outcome !== 'refused') return saved && 'taken';
    const { conversation_id } = saved;
    // A refusal after acceptance is a row in the chat, and `next_step` tells the User from that row.
    const told_from_chat =
      conversation_id !== null &&
      database.read((sql) => sender_event(sql, conversation_id, message_id, 'DESC')) !== undefined;
    return told_from_chat ? 'taken' : 'refused';
  }
  private async send(
    message: PlaceMessage,
    { mode = 'steer', reconciles_sequence }: SendOptions = {},
  ): Promise<void> {
    const { database, core } = this.services;
    const { id: place_id, name: from_place } = this.maker;
    const { read_through, choice, conversation_id } = database.read((sql) => ({
      // Without a value the door marks every message as read.
      read_through: this.posted_through(sql),
      choice: next_choice(sql, place_id),
      conversation_id: current_conversation(sql),
    }));
    // A turn keeps its program and account, so the message with a new one waits, as in the app.
    const now =
      choice && conversation_id !== null
        ? core.options.store.read_conversation(conversation_id)
        : null;
    const must_wait =
      now !== null &&
      (now.backend_key !== choice!.backend_key || now.account_id !== choice!.account_id);
    await send_words(this.services, {
      ...{ id: message.id, text: message.text, files: message.files ?? [] },
      written_at: message.written_at,
      to: CHIEF_TARGET,
      conversation_id: null,
      mode: must_wait && mode === 'steer' ? 'queue' : mode,
      ...{ read_through, choice, reconciles_sequence, from_place },
    });
    if (choice) database.write((tx) => save_choice(tx, place_id, null));
  }
  /** A new message with words that the home has already. */
  private async send_again(
    { text, files }: Pick<PlaceMessage, 'text' | 'files'>,
    options: SendOptions = {},
  ): Promise<void> {
    const id = `${this.maker.id}:again:${randomUUID()}`;
    const written_at = this.services.clock.nowUnix();
    await this.send({ id, text, files, written_at }, options);
  }
  private posted_through(sql: ReadSql): number {
    const row = read_place(sql, this.maker.id);
    return row && row.conversation_id === current_conversation(sql) ? row.posted_sequence : 0;
  }

  // ---- From The Boss -------------------------------------------------------------------------

  /** Posts what waits. A call during a post makes it look again. */
  carry(): void {
    this.more = true;
    if (this.carrying !== null) return;
    this.carrying = this.carry_all()
      .catch((error: unknown) => {
        // The place closes in a pause, and that ends its post.
        if (this.is_open) console.error(`An answer did not reach ${this.maker.name}`, error);
      })
      .finally(() => {
        this.carrying = null;
        // A post that failed ends the loop, also when a new link waits.
        if (this.more && this.is_open) this.carry();
      });
  }
  private async carry_all(): Promise<void> {
    while (this.more) {
      this.more = false;
      await null;
      for (let step; this.is_open && (step = this.next_step()) !== null;) {
        const content = step.post && (await step.post.read());
        if (!content || (!content.text && !content.files.length)) step.done();
        else if (!(await this.post(step.post!.id, content, step.done))) return;
      }
      if (this.is_open && !(await this.carry_card())) return;
    }
  }
  /** One card at a time, so that an answer of The Boss does not wait for many cards. */
  private async carry_card(): Promise<boolean> {
    const cards = this.cards();
    if (cards === null) return true;
    const wait = cards.wait_ms();
    clearTimeout(this.card_timer);
    if (wait > 0) {
      this.card_timer = setTimeout(() => this.carry(), wait).unref();
      return true;
    }
    return await this.services.core.write_admission.lease('write', async (admitted) => {
      if (!admitted) return false;
      if (await cards.step()) this.more = true;
      return true;
    });
  }
  /** Null while nothing is linked. A new link starts with new cards. */
  private cards(): PlaceCards | null {
    const { database } = this.services;
    const { id: place_id } = this.maker;
    const row = database.read((sql) => read_place(sql, place_id));
    if (row === undefined) {
      this.linked_cards = null;
      return null;
    }
    const { linked_at } = row;
    if (this.linked_cards?.linked_at !== linked_at)
      this.linked_cards = {
        linked_at,
        cards: new PlaceCards(
          this.services,
          { place_id, linked_at, command_prefix: this.maker.command_prefix },
          this.place,
          (message, options) => this.send_again(message, options),
        ),
      };
    return this.linked_cards.cards;
  }
  private async post(id: string, { text, files }: Posted, done: () => void): Promise<boolean> {
    return await this.services.core.write_admission.lease('write', async (admitted) => {
      if (!admitted) return false;
      await this.place.post(id, text, files);
      done();
      return true;
    });
  }
  private next_step(): Step | null {
    const { database } = this.services;
    const { id } = this.maker;
    return database.read((sql): Step | null => {
      const row = read_place(sql, id);
      if (row === undefined) return null;
      const { restored_at } = row;
      const time_zone = owner_time_zone(sql);
      if (restored_at !== null && !row.restore_told)
        return {
          post: {
            id: `restored:${restored_at}`,
            read: async () => words(restore_line(restored_at, time_zone)),
          },
          done: () => database.write((tx) => restore_is_told(tx, id, restored_at)),
        };
      const move =
        (to: Position, posted: boolean, more: (tx: TransactionSql) => void = () => {}) =>
        () =>
          database.write(
            (tx) => {
              move_position(tx, id, row, to, posted);
              more(tx);
            },
            { changeSignal: 'silent' },
          );
      const event = next_event(sql, row);
      if (event !== null) {
        const card = this.card_for(sql, event, row);
        if (card !== null)
          return {
            post: null,
            done: move(event, false, (tx) => this.cards()?.want(tx, card.identity, card.source)),
          };
        const read = this.content_for(sql, event);
        // After a restore, the record gives the same numbers to new events.
        const id = `${restored_at === null ? '' : `${restored_at}:`}${event.conversation_id}:${event.sequence}`;
        return { post: read && { id, read }, done: move(event, read !== null) };
      }
      const conversation_id = next_conversation(sql, row.conversation_id);
      return conversation_id === null
        ? null
        : { post: null, done: move({ conversation_id, sequence: 0 }, false) };
    });
  }
  /** What the User can answer, but Review does not hold. */
  private card_for(
    sql: ReadSql,
    { payload, conversation_id, created_at, sequence }: BossEvent,
    { linked_at }: PlaceRow,
  ): { identity: string; source: CardSource } | null {
    if (payload.kind === 'connection_card') {
      const { card, card_id, state } = payload.card;
      const link = { place_id: this.maker.id, linked_at };
      // The User can undo a change that The Boss made.
      return card.type === 'permission_change' &&
        state === 'changed' &&
        user_wrote_last_from(sql, link, created_at)
        ? {
            identity: `changed_permission:${card_id}`,
            source: { kind: 'connection_card', conversation_id, id: card_id },
          }
        : null;
    }
    const refused =
      payload.kind === 'prompt_delivery_refused' || payload.kind === 'prompt_discarded';
    if (!refused && payload.kind !== 'prompt_delivery_uncertain') return null;
    const { sender_message_id: message_id } = payload;
    if (!message_id?.startsWith(`${this.maker.id}:`)) return null;
    // Any other drop is an act of the User.
    if (payload.kind === 'prompt_discarded' && !was_dropped_by_reset(sql, conversation_id))
      return null;
    if (!refused && !is_still_uncertain(sql, conversation_id, message_id)) return null;
    return {
      identity: `not_delivered:${conversation_id}:${sequence}`,
      source: { kind: 'not_delivered', conversation_id, message_id, sequence, refused },
    };
  }
  /** Null for an event that a place does not show. */
  private content_for(sql: ReadSql, event: BossEvent): (() => Promise<Posted>) | null {
    const { origin } = this.services;
    const { payload, conversation_id } = event;
    const link = { place_id: this.maker.id, linked_at: 0 };
    const shown =
      payload.kind === 'turn_ended' && payload.ending === 'completed'
        ? unsent_answer(sql, `${this.maker.id}:`, event)
        : payload;
    if (!shown || !user_wrote_last_from(sql, link, event.created_at)) return null;
    if (shown.kind === 'turn_ended')
      return shown.ending === 'failed'
        ? async () => words(failed_line(shown.error_summary, origin))
        : null;
    if (shown.kind !== 'message_to_owner' && shown.kind !== 'agent_message') return null;
    return async () => {
      const content = await message_content(this.services, conversation_id, shown.content);
      const { text, files, live } = content;
      return { text: paragraphs(text, live && live_line(boss_url(origin))), files };
    };
  }
}
const words = (text: string): Posted => ({ text, files: [] });
const EDITED = 'Edited message:\n\n';
const CHIEF_TARGET = { kind: 'chief' as const, id: CHIEF.id };
