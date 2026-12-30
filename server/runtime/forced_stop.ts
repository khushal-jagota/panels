/** A delete or an archive ends its agents by force. It never waits long for the proof. */
import { setImmediate as other_work } from 'node:timers/promises';
import type { CancellationOrigin } from '../conversation/cancellations.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { observe_promise } from '../core/promise_observer.ts';
import { hold_agents_that_stop, type AgentToStop } from '../message_delivery/data/lifecycles.ts';
import { FORCED_STOP_WAIT_SECONDS } from './configuration.ts';

/**
 * End these agents, wait for the proof of each stop for a short time, then save with or without
 * it. Until the save, the agents take no message and start no work.
 *
 * `save` runs in one step. It takes the rights of every agent in the same write, so a process
 * that is left can do nothing in Regular Staff, and the home repeats its stop until it is gone. It
 * returns the conversations that this closes. If it throws, all of them stay open. One that an
 * agent got after the first stops is stopped here.
 */
export async function with_agents_stopped<T>(
  conversations: ConversationSystem,
  options: {
    agents: readonly AgentToStop[];
    origin: CancellationOrigin;
    /** False when a restore can bring the agents back. */
    for_good: boolean;
  },
  save: () => { value: T; conversation_ids: readonly (string | null)[] },
): Promise<T> {
  const { agents, origin, for_good } = options;
  async function stop(conversation_id: string): Promise<void> {
    try {
      await conversations.force_stop(conversation_id, origin);
    } catch (error) {
      console.error('Could not stop the agent of a conversation', conversation_id, error);
    }
  }
  async function stop_all(): Promise<void> {
    const stops: Promise<void>[] = [];
    for (const { conversation_id } of agents) {
      if (conversation_id === null) continue;
      stops.push(stop(conversation_id));
      // Many stops begin with many writes. The home answers others between them.
      await other_work();
    }
    await Promise.all(stops);
  }
  const release = hold_agents_that_stop(agents);
  try {
    await observe_promise(stop_all(), FORCED_STOP_WAIT_SECONDS * 1000);
    const { value, conversation_ids } = save();
    for (const id of conversation_ids) {
      if (id === null) continue;
      conversations.close_after_stop(id, { for_good });
      if (!agents.some((agent) => agent.conversation_id === id)) void stop(id);
    }
    return value;
  } finally {
    release();
  }
}
