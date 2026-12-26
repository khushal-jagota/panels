/** The access that a running agent works under, against the choice of the User. */
import type { BackendChild } from '../backends/contracts.ts';
import type { BackendCapabilities } from '../../drivers/core/capabilities.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { ConversationCoreOptions } from './contracts.ts';
import type { ConversationState } from './state.ts';

export const child_full_access = new WeakMap<BackendChild, boolean>();

/** What the program itself starts with. Dangerous mode answers its questions, and does not change it. */
export const starts_with_full_access = (
  host: { readonly options: Pick<ConversationCoreOptions, 'access_at_start'> },
  state: ConversationState,
): boolean => host.options.access_at_start?.(state.record.backend_key) === 'full';

export const dangerous_mode_is_on = (host: {
  readonly options: Pick<ConversationCoreOptions, 'dangerous_mode'>;
}): boolean => host.options.dangerous_mode?.() === true;

/** Both say the same. An older machine reads the first one only. */
export const access_at_start = (
  full_access: boolean,
  { startsWithFullAccessUnlessTold }: BackendCapabilities['sessions'],
) => ({
  dangerous_mode: full_access,
  asks_first: !full_access && startsWithFullAccessUnlessTold,
});

/** False: only a new process can take the access of now. */
export async function take_current_access(
  host: Pick<SqliteProcessConversationSystem, 'options' | 'native_operation'>,
  state: ConversationState,
  child: BackendChild,
): Promise<boolean> {
  const { fixesAccessAtStart, changesAccessWhileRunning, startsWithFullAccessUnlessTold } =
    host.options.backend_registry.require_live(state.record.backend_key).capabilities.sessions;
  if (!fixesAccessAtStart) return true;
  const full_access = starts_with_full_access(host, state);
  let known = child_full_access.get(child);
  // The home restarted and kept this child. A program that takes changes can have a newer access
  // than its start says.
  if (known === undefined && !changesAccessWhileRunning) {
    const start = child.saved_start?.();
    if (start) known = startsWithFullAccessUnlessTold ? !start.asks_first : start.dangerous_mode;
  }
  if (known === full_access) return true;
  if (!changesAccessWhileRunning || child.change_access === undefined) return false;
  try {
    await host.native_operation(() => child.change_access!(!full_access));
  } catch (error) {
    console.error(
      `conversation ${state.record.conversation_id}: the running agent did not take its new access`,
      error,
    );
    return false;
  }
  child_full_access.set(child, full_access);
  return true;
}

/**
 * Programs that take a new access only at their start get it with the next message. So does an
 * agent that did not take it here, or not yet.
 */
export function change_access_of_running_agents(host: SqliteProcessConversationSystem): {
  readonly work: readonly Promise<void>[];
  readonly waits_for_next_message: () => Readonly<Record<string, number>>;
} {
  const waiting = new Set<ConversationState>();
  const work = [...host.conversations.values()].flatMap((state) => {
    const { child } = state;
    if (child === null || state.child_is_quarantined) return [];
    waiting.add(state);
    return [
      take_current_access(host, state, child).then((taken) => {
        if (taken) waiting.delete(state);
      }),
    ];
  });
  return {
    work,
    waits_for_next_message: () => {
      const counts: Record<string, number> = {};
      for (const state of waiting) {
        // An agent that has no message yet takes the access before it gets one.
        if (state.running_turn === null && !state.reserved_turn?.prompt_write_attempted) continue;
        const program = state.record.backend_key;
        counts[program] = (counts[program] ?? 0) + 1;
      }
      return counts;
    },
  };
}
