/** One place: its messages go to The Boss, and the answers go out one at a time. */
import { delivery_fate_json, type OwnerSendBody } from '../conversation/http.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { sender_event } from '../conversation/record/data/sender.ts';
import type { Clock } from '../core/clock.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { owner_time_zone } from '../attention/actions.ts';
import { owner_send_outcome, run_owner_send } from '../message_delivery/owner_sends.ts';
import { send_message } from '../message_delivery/service.ts';
import { new_conversation_id } from '../runtime/conversation_start.ts';
import {
  current_conversation,
  is_still_uncertain,
  move_position,
  next_conversation,
  next_event,
  read_place,
  restore_is_told,
  save_restore,
  save_text,
  unsent_answer,
  user_wrote_last_from,
  waiting_question,
  was_dropped_by_reset,
  type BossEvent,
  type Position,
} from './data.ts';
import { line_for, NOT_REACHED, NOT_SURE, restore_line } from './logic/lines.ts';
import type { Place, Saved } from './place.ts';

export interface PlaceMaker {
  /** The place starts the ID of each message with this and a colon. */
  readonly id: string;
  /** The Boss reads this name beside a message from here. */
  readonly name: string;
  make(saved: Saved): Place;
}
export interface BossChatServices {
  readonly database: Database;
  readonly conversations: ConversationSystem;
  readonly clock: Clock;
  /** Null when the home has no address of its own. */
  readonly origin: string | null;
}
type Message = Parameters<Parameters<Place['open']>[0]['take']>[0];
type Step =
  | { readonly text: string; readonly post_id: string; done(): void }
  | { readonly text: null; done(): void };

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

  constructor(services: BossChatServices, maker: PlaceMaker) {
    this.services = services;
    this.maker = maker;
    const { database, conversations } = services;
    this.place = maker.make({
      read: () => database.read((sql) => read_place(sql, maker.id)?.saved_text ?? null),
      write: (value) =>
        conversations.write_admission.lease('write', (admitted) => {
          if (!admitted) throw conversations.write_admission.refusal();
          database.write((tx) => save_text(tx, maker.id, value));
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
    this.closing = this.place.close().catch((error: unknown) => {
      console.error(`${this.maker.name} did not close`, error);
    });
  }
  async settled(): Promise<void> {
    await Promise.allSettled([this.closing, this.carrying, ...this.takes]);
  }

  // ---- To The Boss ---------------------------------------------------------------------------

  private take(message: Message): Promise<'taken' | 'refused'> {
    const { write_admission } = this.services.conversations;
    // The door saves a refusal at a closed gate, so the lease comes before the door.
    const taking = write_admission.lease('send', async (admitted) => {
      if (!admitted) throw write_admission.refusal();
      const known = this.taken_or_refused(message.id);
      if (known !== null) return known;
      let failure: unknown = new Error('The Boss did not take the message');
      try {
        await this.send(message);
      } catch (error) {
        failure = error;
      }
      const outcome = this.taken_or_refused(message.id);
      if (outcome === null) throw failure;
      return outcome;
    });
    this.takes.add(taking);
    const forget = () => this.takes.delete(taking);
    taking.then(forget, forget);
    return taking;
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
  private async send(message: Message): Promise<void> {
    const { database, conversations, clock } = this.services;
    const body: OwnerSendBody = {
      conversation_id: null,
      // Without a value the door marks every message as read.
      owner_read_through_sequence: database.read((sql) => this.posted_through(sql)),
      backend_key: null,
      model: null,
      reasoning_effort: null,
      content: [{ piece: 'text', text: message.text }],
      sender_label: 'owner',
      mode: 'steer',
      sender_message_id: message.id,
      sent_at_unix_milliseconds: Math.floor(message.written_at * 1000),
      reconciles_sequence: null,
      provided_fields: new Set(),
    };
    await run_owner_send(
      database,
      conversations,
      OWNER,
      CHIEF_TARGET,
      body,
      async (_body, recording_receipt) => {
        const delivered = await send_message(
          conversations,
          database,
          clock,
          { principal: OWNER, conversationId: null },
          CHIEF,
          message.text,
          body.mode,
          {
            created_conversation_id: new_conversation_id(),
            owner_read_through_sequence: body.owner_read_through_sequence,
            sender_message_id: message.id,
            sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
            from_place: this.maker.name,
            recording_receipt,
          },
        );
        return {
          conversation_id: delivered.conversation_id,
          ...delivery_fate_json(delivered.fate),
        };
      },
    );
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
        const { text } = step;
        if (text === null) step.done();
        else if (!(await this.post(step.post_id, text, step.done))) return;
      }
    }
  }
  private async post(id: string, text: string, done: () => void): Promise<boolean> {
    return await this.services.conversations.write_admission.lease('write', async (admitted) => {
      if (!admitted) return false;
      await this.place.post(id, text);
      done();
      return true;
    });
  }
  private next_step(): Step | null {
    const { database, origin } = this.services;
    const { id } = this.maker;
    return database.read((sql): Step | null => {
      const row = read_place(sql, id);
      if (row === undefined) return null;
      const { restored_at } = row;
      if (restored_at !== null && !row.restore_told)
        return {
          post_id: `restored:${restored_at}`,
          text: restore_line(restored_at, owner_time_zone(sql)),
          done: () => database.write((tx) => restore_is_told(tx, id, restored_at)),
        };
      const move = (to: Position, posted: boolean) => () =>
        database.write((tx) => move_position(tx, id, row, to, posted), {
          changeSignal: 'silent',
        });
      const event = next_event(sql, row);
      if (event !== null) {
        const text = this.text_for(sql, event, origin);
        return text === null
          ? { text, done: move(event, false) }
          : {
              // After a restore, the record gives the same numbers to new events.
              post_id: `${restored_at === null ? '' : `${restored_at}:`}${event.conversation_id}:${event.sequence}`,
              text,
              done: move(event, true),
            };
      }
      const conversation_id = next_conversation(sql, row.conversation_id);
      return conversation_id === null
        ? null
        : { text: null, done: move({ conversation_id, sequence: 0 }, false) };
    });
  }
  private text_for(sql: ReadSql, event: BossEvent, origin: string | null): string | null {
    const { payload } = event;
    const from_here = `${this.maker.id}:`;
    if (payload.kind === 'prompt_delivery_refused' || payload.kind === 'prompt_discarded') {
      if (!payload.sender_message_id?.startsWith(from_here)) return null;
      const act_of_the_user =
        payload.kind === 'prompt_discarded' && !was_dropped_by_reset(sql, event.conversation_id);
      return act_of_the_user ? null : NOT_REACHED;
    }
    if (payload.kind === 'prompt_delivery_uncertain') {
      const { sender_message_id: message_id } = payload;
      return message_id?.startsWith(from_here) &&
        is_still_uncertain(sql, event.conversation_id, message_id)
        ? NOT_SURE
        : null;
    }
    const shown =
      payload.kind === 'turn_ended' && payload.ending === 'completed'
        ? unsent_answer(sql, from_here, event)
        : payload.kind === 'message_to_owner' || payload.kind === 'turn_ended'
          ? payload
          : waiting_question(sql, event);
    const text = shown && line_for(shown, origin);
    return text !== null && user_wrote_last_from(sql, from_here, event) ? text : null;
  }
}
const CHIEF_TARGET = { kind: 'chief' as const, id: CHIEF.id };
