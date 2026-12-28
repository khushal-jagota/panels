import { AsyncLocalStorage } from 'node:async_hooks';
import { PlannerError } from '../core/contracts.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import type { Principal } from '../core/contracts.ts';
import {
  PromptDeliveryStarted,
  PromptDeliveryInjected,
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  PromptDeliveryRefusalReason,
  PromptDeliveryMode,
} from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { manager_lifecycle_lock } from '../managers/service.ts';
import { sender_conversation_link_key } from '../message_delivery/service.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import type { Database } from '../core/database/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import type { RequestDelivery, RequestDeliveryStatus } from '../shared/conversationView.ts';
import type { RequestCards } from './delivery.ts';
import { current_conversation, origin_conversation } from './origin.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';

type Delivery = readonly [RequestDeliveryStatus, string | null];
export interface RequestCardRuntime {
  readonly database: Database;
  readonly core: SqliteProcessConversationSystem;
  readonly writes: ConversationHttpWriteScope;
  now(): number;
}
/** Tells the agent the result of its card, in the conversation that asked, at most once. */
export class RequestCardOperations<
  Body extends { delivery: RequestDelivery | null },
  Runtime extends RequestCardRuntime = RequestCardRuntime,
> {
  readonly runtime: Runtime;
  readonly cards: RequestCards<Body>;
  private readonly sender_label: string;
  private readonly tasks = new Set<Promise<unknown>>();
  /** A second lease inside one operation could wait for a pause that waits for the first. */
  private readonly inside = new AsyncLocalStorage<true>();

  constructor(runtime: Runtime, cards: RequestCards<Body>, sender_label: string) {
    this.runtime = runtime;
    this.cards = cards;
    this.sender_label = sender_label;
  }

  async shield_operation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.inside.getStore()) return await operation();
    const task = this.runtime.writes.run(() =>
      Promise.resolve().then(() =>
        this.runtime.core.write_admission.lease('save', async (admitted) => {
          if (!admitted) throw this.runtime.core.write_admission.refusal();
          return await this.inside.run(true, operation);
        }),
      ),
    );
    this.tasks.add(task);
    void task.then(
      () => this.tasks.delete(task),
      () => this.tasks.delete(task),
    );
    return await task;
  }

  finish_operations(options: StopOptions): Promise<void> {
    return observe_shutdown(
      this.settled(),
      options,
      'Request card operations remain unfinished at the shutdown deadline.',
    );
  }

  async settled(): Promise<void> {
    while (this.tasks.size !== 0) await Promise.allSettled([...this.tasks]);
  }

  /** Each start and each end of a pause sends the messages that a stop or that pause held back. */
  start_deliveries(first: () => Promise<void> = async () => {}): void {
    const { database, core } = this.runtime;
    core.write_admission.on_open(() => {
      void this.shield_operation(async () => {
        // It sends its own messages, so the look at the unsent ones comes after it.
        await first().catch((error: unknown) => console.error('cards were not closed', error));
        await this.dispatch_each(database.read((sql) => this.cards.unsent(sql)));
      }).catch((error: unknown) =>
        console.error('saved request card results were not sent', error),
      );
    });
  }
  /** One failure does not keep the other agents from their message. */
  protected async dispatch_each(
    attempts: readonly { card: string; attempt_id: string | null }[],
  ): Promise<void> {
    const told = await Promise.allSettled(
      attempts.map(({ card, attempt_id }) => this.dispatch(card, attempt_id)),
    );
    for (const result of told)
      if (result.status === 'rejected')
        console.error('an agent did not hear the result of its card', result.reason);
  }

  async dispatch(request_id: string, attempt_id: string | null): Promise<Body> {
    const { database, core } = this.runtime;
    if (attempt_id === null) return database.read((sql) => this.cards.read(sql, request_id));
    const { row, attempt } = database.read((sql) => ({
      row: this.cards.row(sql, request_id),
      attempt: this.cards.attempt(sql, attempt_id)!,
    }));
    const origin = row.conversation_id;
    const principal: Principal = { kind: row.requester_kind, id: row.requester_id };
    // The card of a sub-agent stands in the chat of its asker, and the result goes to the sub-agent.
    const to =
      principal.kind === 'subagent'
        ? database.read((sql) => current_conversation(sql, principal))
        : origin;
    /** Null if the chat did not take the message, so it can still be sent. */
    const deliver = async (): Promise<Delivery | null> => {
      if (to === null) return ['refused', 'requesting_conversation_retired'];
      let link_key: string;
      try {
        link_key = sender_conversation_link_key(database, principal);
      } catch (error) {
        if (!(error instanceof PlannerError)) throw error;
        return ['refused', 'requesting_conversation_retired'];
      }
      return await conversation_link_lock(link_key).run(async (): Promise<Delivery | null> => {
        try {
          database.read((sql) =>
            origin_conversation(sql, {
              principal,
              conversationId: to,
            }),
          );
        } catch (error) {
          if (!(error instanceof PlannerError)) throw error;
          return ['refused', 'requesting_conversation_retired'];
        }
        let fate;
        try {
          fate = await core.send(to, text_message_content(attempt.prompt), {
            sender_label: this.sender_label,
            sender_message_id: attempt.sender_message_id,
            mode: PromptDeliveryMode.steer,
            record_refusal: true,
          });
        } catch (error) {
          if (error instanceof NotTaken) return null;
          // A missing response cannot establish that the provider received nothing.
          console.error('request card result delivery failed', to, error);
          return ['uncertain', null];
        }
        if (fate instanceof PromptDeliveryStarted) return ['started', null];
        if (fate instanceof PromptDeliveryInjected) return ['injected', null];
        if (fate instanceof PromptDeliveryQueued) return ['queued', null];
        if (fate instanceof PromptDeliveryRefused)
          return [
            fate.refusal_reason === PromptDeliveryRefusalReason.write_to_backend_failed
              ? 'uncertain'
              : 'refused',
            fate.refusal_reason,
          ];
        if (fate instanceof PromptDeliverySuppressed) return ['canceled', null];
        if (fate instanceof PromptDeliveryUncertain) return ['uncertain', null];
        throw new Error('unknown credential result delivery fate');
      });
    };
    // Match Manager deletion and ordinary addressed delivery: lifecycle before association.
    const delivery =
      principal.kind === 'manager'
        ? await manager_lifecycle_lock(principal.id).run(deliver)
        : await deliver();
    if (delivery === null) return database.read((sql) => this.cards.read(sql, request_id));
    const [status, reason] = delivery;
    return await core.record_events_transaction(origin, (tx) => {
      const event = this.cards.settle_attempt(tx, attempt_id, status, reason, this.runtime.now());
      return { value: this.cards.read(tx, request_id), payloads: event === null ? [] : [event] };
    });
  }
}
