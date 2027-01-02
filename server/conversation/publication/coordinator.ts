import { activity_holds_work, conversation_activity } from '../activity.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Database, TransactionSql } from '../../core/database/contracts.ts';
import type { CurrentAuthority } from '../../shared/navigation.ts';
import {
  SignalUnavailable,
  SignalSnapshot,
  SignalBatch,
  ConversationSignalPublicationV1,
} from '../contracts.ts';
import type {
  ConversationAttention,
  SignalDurableFacts,
  SignalAttachment,
  SignalAvailability,
  SignalInvalidation,
  SignalPublicationSource,
  SignalParticipant,
  SignalInstaller,
  SignalDeletion,
} from '../contracts.ts';
import type { SaveAttempt } from '../runtime/contracts.ts';
import { save_attempt } from '../runtime/save_attempt.ts';
import type { RuntimeMutation } from '../runtime/contracts.ts';
import { NO_SIGN_IN_ROWS, connection_waits, sign_in_rows } from '../../connections/waiting.ts';
import type { ConnectionWait, SignInRows } from '../../connections/waiting.ts';
import { conversations_waiting_for_checks } from '../../github/check_waits/waiting.ts';
import { connection_attention } from './attention.ts';
import { readAllDurableFacts } from './durable.ts';
import { read_durable_facts } from './reader.ts';
import * as persistence from './persistence.ts';
import { open_questions, type PendingTurn } from './questions.ts';

const identity = () => randomUUID().replaceAll('-', '');

function sync<T>(work: () => T): T {
  const result = work();
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    if (result instanceof Promise) void result.catch(() => {});
    throw new TypeError('Signal publication callbacks must be synchronous');
  }
  return result;
}

type PublishedAttention = (
  tx: TransactionSql,
  conversation_id: string,
  attention: ConversationAttention,
  previous: ConversationAttention | undefined,
) => void;

export class SignalPublicationCoordinator implements SignalPublicationSource {
  private readonly database: Database;
  private readonly require_ownership: () => void;
  private readonly published: PublishedAttention;
  private readonly delivery_session_id = identity();
  private scope = '';
  private epoch = '';
  private initialized = false;
  private phase: 'bootstrap' | 'installation' | 'runtime' = 'bootstrap';
  private generation = 0;
  private state: SignalAvailability['state'] = 'initializing';
  private reason: string | null = 'initializing';
  private turn: ((id: string) => PendingTurn | null) | null = null;
  private attachment: SignalAttachment | null = null;
  private participant: SignalParticipant | null = null;
  private unavailable: ((value: SignalInvalidation) => void) | null = null;
  private attempt: { id: string; mutations: readonly RuntimeMutation[] } | null = null;
  private readonly watchers = new Set<() => void>();

  constructor(options: {
    database: Database;
    require_runtime_ownership: () => void;
    /** Hears each changed attention inside the source transaction. The alerts use it. */
    published?: PublishedAttention;
  }) {
    this.published = options.published ?? (() => {});
    this.database = options.database;
    this.require_ownership = options.require_runtime_ownership;
  }

  get runtime_epoch(): string {
    return this.epoch;
  }

  bind_runtime(reader: (id: string) => PendingTurn | null): void {
    if (this.phase === 'runtime') throw new Error('cannot replace live Signal runtime bindings');
    this.turn = reader;
  }

  private require_authority(): void {
    try {
      this.require_ownership();
    } catch (error) {
      this.invalidate('authority_lost');
      throw error;
    }
  }

  current_read(): void {
    this.require_authority();
    if (this.state !== 'current')
      throw new SignalUnavailable(this.reason ?? 'Signal is not active');
  }

  signal_availability(): SignalAvailability {
    if (this.reason !== 'authority_lost') {
      try {
        this.require_authority();
      } catch (error) {
        console.warn('Signal publication authority was lost', error);
      }
    }
    return { generation: this.generation, state: this.state, reason: this.reason };
  }

  /** Server start passes every conversation's stored facts at once. Other callers read one. */
  private attention(
    tx: TransactionSql,
    id: string,
    sign_ins: SignInRows,
    batch?: {
      durable: SignalDurableFacts;
      waits: ReadonlyMap<string, ConnectionWait>;
      waiting_for_checks: ReadonlySet<string>;
    },
  ): ConversationAttention | null {
    const durable = batch?.durable ?? read_durable_facts(tx, id);
    if (!durable) return null;
    const waits = batch?.waits ?? connection_waits(tx, [id]);
    if (!this.turn) throw new Error('Signal runtime is not bound');
    const turn = this.turn(id);
    const questions = open_questions(tx, id, turn);
    const open_ask = questions.length > 0;
    const activity = conversation_activity({
      turn_running: turn !== null,
      open_ask,
      turn_starting: durable.turn_starting,
      live_background_task: durable.has_live_background_task,
      waiting_for_checks: (
        batch?.waiting_for_checks ?? conversations_waiting_for_checks(tx, [id])
      ).has(id),
      last_turn_failed: durable.last_turn_failed,
    });
    return {
      activity,
      signal: {
        ...(durable.account_used_up ? { account_used_up: true as const } : {}),
        working: activity_holds_work(activity),
        message_for_owner: durable.message_for_owner,
      },
      ...connection_attention(waits.get(id), sign_ins.rows.get(id), open_ask),
      open_questions: questions,
      last_turn_failed: durable.last_turn_failed,
      unread_urgent_message: durable.unread_urgent_message,
    };
  }

  /**
   * A change in one conversation can move a sign-in to the page of another one, or change who waits
   * there. That one is published again too.
   */
  private publish_moved_sign_ins(tx: TransactionSql): SignInRows {
    const changed = tx
      .all<{ conversation_id: string }>('SELECT conversation_id FROM signal_publication_dirty')
      .map(({ conversation_id }) => conversation_id);
    const waited = [...persistence.published_attention(tx, changed).values()].some(
      ({ waiting_sign_ins }) => waiting_sign_ins.length > 0,
    );
    if (
      !waited &&
      ![...connection_waits(tx, changed).values()].some(({ sign_ins }) => sign_ins.length > 0)
    )
      return NO_SIGN_IN_ROWS;
    const sign_ins = sign_in_rows(tx);
    for (const [id, had] of persistence.published_attention(tx, sign_ins.waiting))
      if (!isDeepStrictEqual(had.review_sign_ins, sign_ins.rows.get(id) ?? []))
        persistence.mark_changed(tx, id);
    return sign_ins;
  }

  initialize(): void {
    this.require_authority();
    if (!this.turn) throw new Error('bind reconciled runtime before Signal initialization');
    if (this.initialized) throw new Error('Signal producer is already initialized');
    const epoch = identity();
    const scope = this.database.write(
      (tx) => {
        const prior = tx.get<{ scope: string }>('SELECT scope FROM signal_publication_meta');
        const scope = prior?.scope ?? identity();
        tx.run('DELETE FROM signal_publication_meta');
        tx.run('INSERT INTO signal_publication_meta VALUES(1,?,?,0)', [scope, epoch]);
        tx.run('DELETE FROM signal_publication_values');
        tx.run('DELETE FROM signal_publication_dirty');
        tx.run('DELETE FROM signal_publication_associations');
        const facts = readAllDurableFacts(tx);
        const ids = facts.map((row) => row.conversation_id);
        const waits = connection_waits(tx, ids);
        const waiting_for_checks = conversations_waiting_for_checks(tx, ids);
        const sign_ins = sign_in_rows(tx);
        for (const { conversation_id, durable } of facts) {
          const attention = this.attention(tx, conversation_id, sign_ins, {
            durable,
            waits,
            waiting_for_checks,
          })!;
          const value = new ConversationSignalPublicationV1({
            conversation_id,
            runtime_epoch: epoch,
            conversation_revision: 0,
            attention,
          });
          tx.run('INSERT INTO signal_publication_values VALUES(?,0,?)', [
            conversation_id,
            persistence.encode(value),
          ]);
        }
        return scope;
      },
      { changeSignal: 'silent' },
    );
    this.scope = scope;
    this.epoch = epoch;
    this.initialized = true;
    this.phase = 'installation';
  }

  readonly save_attempt: SaveAttempt = (id, work, mutations) => {
    const previous = this.attempt;
    this.attempt = { id, mutations };
    try {
      return save_attempt(id, work, mutations);
    } finally {
      this.attempt = previous;
    }
  };

  readonly finalize_signal = (tx: TransactionSql): void => {
    if (!this.initialized) return;
    if (this.attempt?.mutations.some((mutation) => mutation.active !== false))
      persistence.mark_changed(tx, this.attempt.id);
    const relevant = tx.get('SELECT 1 FROM signal_publication_dirty LIMIT 1');
    const associated = tx.get('SELECT 1 FROM signal_publication_associations LIMIT 1');
    if (!relevant && !associated) return;
    const base = persistence.cursor(tx);
    if (base.runtime_epoch !== this.epoch) throw new SignalUnavailable('obsolete producer epoch');
    const replacements: ConversationSignalPublicationV1[] = [];
    const deletions: SignalDeletion[] = [];
    const sign_ins = this.publish_moved_sign_ins(tx);
    for (const row of tx.all<{ conversation_id: string }>(
      'SELECT conversation_id FROM signal_publication_dirty ORDER BY conversation_id',
    )) {
      const id = row.conversation_id;
      const previous = tx.get<{ revision: number; value: string | null }>(
        'SELECT revision,value FROM signal_publication_values WHERE conversation_id=?',
        [id],
      );
      const before = previous?.value
        ? (JSON.parse(previous.value) as ConversationSignalPublicationV1).attention
        : undefined;
      const attention = this.attention(tx, id, sign_ins);
      let body: string | null;
      let revision: number;
      if (attention === null) {
        if (!previous || previous.value === null) continue;
        revision = previous.revision + 1;
        deletions.push({
          conversation_id: id,
          runtime_epoch: this.epoch,
          conversation_revision: revision,
        });
        body = null;
      } else {
        if (before && persistence.encode(before) === persistence.encode(attention)) continue;
        revision = previous ? previous.revision + 1 : 0;
        const value = new ConversationSignalPublicationV1({
          conversation_id: id,
          runtime_epoch: this.epoch,
          conversation_revision: revision,
          attention,
        });
        replacements.push(value);
        body = persistence.encode(value);
      }
      tx.run(
        `INSERT INTO signal_publication_values VALUES(?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET revision=excluded.revision,value=excluded.value`,
        [id, revision, body],
      );
      if (attention !== null) sync(() => this.published(tx, id, attention, before));
    }
    const associations = persistence.associations(tx);
    const cursor = { ...base, sequence: base.sequence + 1 };
    const batch = new SignalBatch({
      base_cursor: base,
      cursor,
      replacements,
      deletions,
      associations,
    });
    tx.run('UPDATE signal_publication_meta SET sequence=?', [cursor.sequence]);
    tx.run('DELETE FROM signal_publication_dirty');
    tx.run('DELETE FROM signal_publication_associations');
    if (this.participant) sync(() => this.participant!(tx, batch));
  };

  attach_signal_publication(options: {
    install: SignalInstaller;
    participate: SignalParticipant;
    unavailable: (value: SignalInvalidation) => void;
  }): SignalAttachment {
    this.require_authority();
    if (!this.initialized) throw new Error('Signal producer is not initialized');
    const snapshot = this.database.write((tx) => {
      const snapshot = new SignalSnapshot({
        installation_id: identity(),
        cursor: persistence.cursor(tx),
        values: persistence.values(tx),
      });
      sync(() => options.install(tx, snapshot));
      return snapshot;
    });
    let closed = false;
    const attachment: SignalAttachment = {
      capture_permit: () => {
        this.current_read();
        if (closed || this.attachment !== attachment)
          throw new SignalUnavailable('Signal attachment is not active');
        return {
          scope: this.scope,
          runtime_epoch: this.epoch,
          installation_id: snapshot.installation_id,
          generation: this.generation,
        };
      },
      validate: (permit) => {
        if (persistence.encode(permit) !== persistence.encode(attachment.capture_permit()))
          throw new SignalUnavailable('Signal generation changed');
      },
      close: () => {
        if (closed) return;
        closed = true;
        if (this.attachment === attachment) {
          this.invalidate('detached');
          this.attachment = null;
          this.participant = null;
          this.unavailable = null;
        }
      },
    };
    // Installation can fail, so keep old permits and subscriptions until its transaction
    // succeeds, then replace the authority before notifying them.
    const previous_unavailable = this.unavailable;
    const previous_watchers = [...this.watchers];
    this.watchers.clear();
    this.participant = options.participate;
    this.unavailable = options.unavailable;
    this.generation += 1;
    this.attachment = attachment;
    this.phase = 'runtime';
    this.state = 'current';
    this.reason = null;
    this.notify_invalidation('detached', previous_unavailable, previous_watchers);
    return attachment;
  }

  invalidate(reason: SignalInvalidation['reason']): void {
    this.generation += 1;
    this.state = 'unavailable';
    this.reason = reason;
    const watchers = [...this.watchers];
    this.watchers.clear();
    this.notify_invalidation(reason, this.unavailable, watchers);
  }

  private notify_invalidation(
    reason: SignalInvalidation['reason'],
    unavailable: ((value: SignalInvalidation) => void) | null,
    watchers: readonly (() => void)[],
  ): void {
    if (unavailable) {
      try {
        sync(() => unavailable({ generation: this.generation, reason }));
      } catch (error) {
        console.error('Signal publication unavailability consumer failed', error);
      }
    }
    for (const watcher of watchers) {
      try {
        sync(watcher);
      } catch (error) {
        console.error('Signal publication watcher failed', error);
      }
    }
  }

  capture(): CurrentAuthority {
    this.current_read();
    if (!this.attachment) throw new SignalUnavailable('Signal attachment is not active');
    const permit = this.attachment.capture_permit();
    return {
      delivery_session_id: this.delivery_session_id,
      availability: { state: 'current', generation: String(permit.generation), reason: null },
      permit: { ...permit, generation: String(permit.generation) },
    };
  }

  validate(value: CurrentAuthority): void {
    if (persistence.encode(value) !== persistence.encode(this.capture()))
      throw new SignalUnavailable('Signal generation changed');
  }

  watch(value: CurrentAuthority, invalidate: () => void): () => void {
    this.validate(value);
    const notify = () => invalidate();
    this.watchers.add(notify);
    return () => {
      this.watchers.delete(notify);
    };
  }
}
