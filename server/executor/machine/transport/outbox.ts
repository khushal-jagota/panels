import {
  observe_shutdown,
  is_shutdown_business_cancellation,
} from '../../../conversation/shutdown.ts';
import { observe_promise } from '../../../core/promise_observer.ts';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { encode_bounded } from '../../protocol.ts';
import type {
  AcceptanceReceipt,
  ItemBatch,
  ItemBatchReply,
  QueuedEnvelope,
} from '../../wire.generated.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import type { ItemRow } from '../storage/contracts.ts';
import { stored_payload } from '../storage/delivery.ts';
import { row_envelope } from '../storage/envelopes.ts';
import {
  MAX_ITEM_BATCH_BYTES,
  MAX_OUTBOX_SENDERS,
  OUTBOX_ITEM_DELIVERY_SECONDS,
  OUTBOX_RETRY_INITIAL_SECONDS,
  OUTBOX_RETRY_MAX_SECONDS,
  RELAYED_COMMAND_LIMIT_SECONDS,
} from '../configuration.ts';
import type { MachineHttpClient } from './http.ts';
import { ExecutorHttpError } from './errors.ts';

interface ConversationSending {
  retry_at: number;
  delay: number;
  attempt: number;
  /** The item whose contact time runs, and the contact time already counted for it. */
  front: string | null;
  contact_counted_ms: number;
}
export interface OutboxSenderOptions {
  readonly store: Pick<
    OutboxStore,
    | 'root'
    | 'sender_id'
    | 'pending'
    | 'pending_conversations'
    | 'acknowledge'
    | 'pending_events'
    | 'spend_delivery_contact'
    | 'fail_delivery'
  >;
  readonly client: Pick<MachineHttpClient, 'post_items'>;
  /** Time in contact with the home so far, from the lease. */
  readonly contact_ms: () => number;
  readonly notify_confirmed: (receipt: AcceptanceReceipt) => void;
  readonly warn: (message: string) => void;
  readonly on_failure: (error: unknown) => void;
}
class RetryLater extends Error {}

/** An old command can undo what a person did since, such as a restart by hand. */
function late_command_refusal(row: ItemRow): string | null {
  if (row.kind !== 'cli_write') return null;
  const relayed_at_ms = stored_payload(row).relayed_at_ms;
  return relayed_at_ms !== undefined &&
    Date.now() - relayed_at_ms > RELAYED_COMMAND_LIMIT_SECONDS * 1000
    ? `This command did not reach Home within ${RELAYED_COMMAND_LIMIT_SECONDS / 60} minutes, so it did not run. Check the current state before you give it again.`
    : null;
}

/**
 * A home that is closed for an update accepts leases but refuses the whole request, before it
 * reads an item. An item that must wait gets its `retry_later` inside an accepted reply.
 */
function home_takes_no_items(error: unknown): boolean {
  return error instanceof ExecutorHttpError && error.status === 503 && error.code === 'retry_later';
}
function reset(state: ConversationSending): void {
  state.delay = OUTBOX_RETRY_INITIAL_SECONDS;
  state.retry_at = 0;
  state.attempt = 0;
}
function diagnostic(error: unknown): string {
  if (error instanceof ExecutorHttpError)
    return `HTTP ${error.status} ${error.code}: ${error.message}`;
  if (error instanceof RetryLater) return `retry_later: ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export class MachineOutboxSender {
  private readonly options: OutboxSenderOptions;
  private readonly cancellation = new AbortController();
  private readonly senders = new Map<string, Promise<void>>();
  private readonly states = new Map<string, ConversationSending>();
  private readonly failures = new Set<unknown>();
  private task: Promise<void> | undefined;
  private closed = false;
  private pending_wake: (() => void) | undefined;
  private wake_requested = false;
  readonly wake = (): void => {
    this.wake_requested = true;
    this.pending_wake?.();
  };
  constructor(options: OutboxSenderOptions) {
    this.options = options;
  }
  private failed(error: unknown): void {
    if (this.closed && is_shutdown_business_cancellation(error)) return;
    const first = this.failures.size === 0;
    this.failures.add(error);
    this.closed = true;
    this.cancellation.abort();
    this.wake();
    if (first) this.options.on_failure(error);
  }
  start(): void {
    if (this.closed) throw new ServerLifecycleError('Mac outbox sender is stopped.');
    if (this.task) return;
    this.options.store.pending_events.on('pending', this.wake);
    this.task = this.run();
    void this.task.catch((error: unknown) => this.failed(error));
  }
  private batch(conversation_id: string, front_only: boolean): ItemBatch | null {
    const store = this.options.store;
    const batch: ItemBatch = { sender_id: store.sender_id, items: [] };
    let size = encode_bounded(batch, 'ItemBatch').byteLength;
    for (const row of store.pending(conversation_id)) {
      const envelope = row_envelope(store.sender_id, row);
      const item = { envelope, sender_refusal: late_command_refusal(row) };
      const bytes =
        encode_bounded(item, 'ItemSubmission', { limit: MAX_ITEM_BATCH_BYTES }).byteLength + 1;
      if (batch.items.length && size + bytes > MAX_ITEM_BATCH_BYTES) break;
      batch.items.push(item);
      size += bytes;
      if (front_only || envelope.kind !== 'backend_event') break;
    }
    return batch.items.length ? batch : null;
  }
  private async settle_failure(
    envelope: QueuedEnvelope,
    state: ConversationSending,
    reason: string,
    outcome: 'unconfirmed' | 'refused',
  ): Promise<void> {
    const receipt: AcceptanceReceipt = {
      sender_id: envelope.sender_id,
      submission_id: envelope.submission_id,
      disposition: 'refused',
      accepted_at_vps_ms: 0,
      result: {
        local_delivery_failure: true,
        delivery_outcome: outcome,
        error: { code: 'outbox_delivery_failed', message: reason },
      },
    };
    await this.options.store.fail_delivery(
      envelope.submission_id,
      Buffer.from(encode_bounded(receipt, 'AcceptanceReceipt', { limit: MAX_ITEM_BATCH_BYTES })),
      reason,
      () => this.options.notify_confirmed(receipt),
    );
    this.options.warn(
      `Outbox item failed conversation=${envelope.conversation_id} sequence=${envelope.sequence} attempt=${state.attempt} outcome=${outcome}: ${reason}`,
    );
    reset(state);
  }
  private async apply_reply(batch: ItemBatch, reply: ItemBatchReply): Promise<void> {
    const { store, notify_confirmed } = this.options;
    if (reply.receipts.length > batch.items.length) throw new Error('Too many outbox receipts.');
    for (let index = 0; index < reply.receipts.length; index++) {
      const receipt = reply.receipts[index]!,
        envelope = batch.items[index]!.envelope;
      if (receipt.submission_id !== envelope.submission_id)
        throw new Error('Outbox receipt names a different item.');
      await store.acknowledge(
        receipt.submission_id,
        receipt.sender_id,
        Buffer.from(encode_bounded(receipt, 'AcceptanceReceipt', { limit: MAX_ITEM_BATCH_BYTES })),
        () => notify_confirmed(receipt),
      );
    }
    const stop = reply.stop;
    if (stop == null) {
      if (reply.receipts.length !== batch.items.length)
        throw new Error('Partial outbox reply has no stop.');
      return;
    }
    const envelope = batch.items[reply.receipts.length]?.envelope;
    if (!envelope || envelope.sequence !== stop.sequence)
      throw new Error('Outbox stop is outside this batch.');
    if (stop.reason === 'retry_later') throw new RetryLater(stop.message);
    throw new Error('Outbox stop requests files that no item carries.');
  }
  private async post(conversation_id: string, batch: ItemBatch): Promise<ItemBatchReply> {
    const signal = this.cancellation.signal;
    const observed = await observe_promise(
      this.options.client.post_items(conversation_id, batch, signal),
      signal,
    );
    if (!observed.completed) throw signal.reason;
    return observed.value;
  }
  /**
   * The item used its contact time. Tell the home, so the conversation shows the gap in the
   * item's own place. One try only: this report must not hold later items either.
   */
  private async set_aside(
    envelope: QueuedEnvelope,
    state: ConversationSending,
    reason: string,
  ): Promise<void> {
    const report: ItemBatch = {
      sender_id: envelope.sender_id,
      items: [{ envelope, sender_refusal: reason }],
    };
    let outcome: 'unconfirmed' | 'refused' = 'unconfirmed';
    try {
      const reply = await this.post(envelope.conversation_id, report);
      if (reply.receipts[0]?.disposition === 'refused') outcome = 'refused';
      else {
        // The home already held the item and only its receipt was lost.
        await this.apply_reply(report, reply);
        reset(state);
        return;
      }
    } catch (error) {
      if (this.closed) return;
      this.options.warn(
        `Outbox could not report a missing item conversation=${envelope.conversation_id} sequence=${envelope.sequence}: ${diagnostic(error)}`,
      );
    }
    await this.settle_failure(envelope, state, reason, outcome);
  }
  private async send_batch(conversation_id: string, state: ConversationSending): Promise<void> {
    // After a failed try the front item goes alone, so a bad item cannot take good ones with it.
    const batch = this.batch(conversation_id, state.attempt > 0);
    if (batch === null) return;
    const front = batch.items[0]!.envelope.submission_id;
    if (state.front !== front) {
      state.front = front;
      state.contact_counted_ms = this.options.contact_ms();
    }
    state.attempt++;
    try {
      await this.apply_reply(batch, await this.post(conversation_id, batch));
      reset(state);
    } catch (error) {
      if (!this.closed) await this.retry_or_set_aside(conversation_id, state, error);
    }
  }
  private async retry_or_set_aside(
    conversation_id: string,
    state: ConversationSending,
    error: unknown,
  ): Promise<void> {
    const pending = this.batch(conversation_id, true)?.items[0]?.envelope;
    if (!pending) return;
    const reason = diagnostic(error);
    const contact = this.options.contact_ms();
    if (state.front !== pending.submission_id) {
      // A receipted prefix advanced the front. Its successor starts with its own time.
      state.front = pending.submission_id;
      state.contact_counted_ms = contact;
    }
    const used = this.options.store.spend_delivery_contact(
      pending.submission_id,
      home_takes_no_items(error) ? 0 : contact - state.contact_counted_ms,
    );
    state.contact_counted_ms = contact;
    const left_ms = OUTBOX_ITEM_DELIVERY_SECONDS * 1000 - used;
    if (left_ms <= 0 && !home_takes_no_items(error)) {
      await this.set_aside(
        pending,
        state,
        `No receipt from the home within ${OUTBOX_ITEM_DELIVERY_SECONDS} seconds of contact. Last error: ${reason}`,
      );
      return;
    }
    // Contact advances only with each lease, so a very short wait would be a busy loop.
    const retry_ms = Math.min(
      state.delay * 1000,
      Math.max(OUTBOX_RETRY_INITIAL_SECONDS * 1000, left_ms),
    );
    this.options.warn(
      `Outbox delivery failed conversation=${conversation_id} sequence=${pending.sequence} attempt=${state.attempt} retry_in=${retry_ms / 1000}s: ${reason}`,
    );
    state.retry_at = Date.now() + retry_ms;
    state.delay =
      error instanceof RetryLater
        ? OUTBOX_RETRY_INITIAL_SECONDS
        : Math.min(state.delay * 2, OUTBOX_RETRY_MAX_SECONDS);
  }
  private async run(): Promise<void> {
    while (!this.closed) {
      this.wake_requested = false;
      let waiting: readonly (readonly [string, number])[];
      try {
        waiting = this.options.store.pending_conversations(null);
      } catch (error) {
        this.options.warn(`Outbox scan failed: ${diagnostic(error)}`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, OUTBOX_RETRY_INITIAL_SECONDS * 1000);
          this.pending_wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.pending_wake = undefined;
        continue;
      }
      const waiting_set = new Set(waiting.map(([id]) => id));
      for (const id of this.states.keys())
        if (!waiting_set.has(id) && !this.senders.has(id)) this.states.delete(id);
      for (const [id] of waiting)
        if (!this.states.has(id))
          this.states.set(id, {
            retry_at: 0,
            delay: OUTBOX_RETRY_INITIAL_SECONDS,
            attempt: 0,
            front: null,
            contact_counted_ms: 0,
          });
      const now = Date.now();
      for (const [id, state] of [...this.states]) {
        if (this.closed || this.senders.size >= MAX_OUTBOX_SENDERS) break;
        if (this.senders.has(id) || state.retry_at > now || !waiting_set.has(id)) continue;
        this.states.delete(id);
        this.states.set(id, state);
        const task = Promise.resolve()
          .then(() => this.send_batch(id, state))
          .finally(() => {
            this.senders.delete(id);
            this.wake();
          });
        this.senders.set(id, task);
        void task.catch((error: unknown) => this.failed(error));
      }
      if (!this.wake_requested)
        await new Promise<void>((resolve) => {
          const deadlines = [...this.states]
            .filter(([id, state]) => !this.senders.has(id) && state.retry_at > now)
            .map(([, state]) => state.retry_at);
          const timer = deadlines.length
            ? setTimeout(resolve, Math.max(0, Math.min(...deadlines) - Date.now()))
            : undefined;
          this.pending_wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      this.pending_wake = undefined;
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.closed = true;
    this.options.store.pending_events.off('pending', this.wake);
    this.cancellation.abort();
    this.wake();
    return observe_shutdown(this.settled(), options, 'Mac outbox delivery remains unfinished.');
  }
  async settled(): Promise<void> {
    const results = await Promise.allSettled([this.task, ...this.senders.values()]);
    for (const result of results)
      if (
        result.status === 'rejected' &&
        !(this.closed && is_shutdown_business_cancellation(result.reason))
      )
        this.failures.add(result.reason);
    if (this.failures.size === 1) throw [...this.failures][0];
    if (this.failures.size) throw new AggregateError(this.failures, 'Mac outbox delivery failed.');
  }
}
