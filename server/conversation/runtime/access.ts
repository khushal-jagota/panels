/** The access that a running agent works under, against the choice of the User. */
import type { StartAccess } from '../../agent_access/contracts.ts';
import type { BackendChild, ChangedAccess } from '../backends/contracts.ts';
import type { BackendCapabilities } from '../../drivers/core/capabilities.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { ConversationCoreOptions } from './contracts.ts';
import type { ConversationState } from './state.ts';

/** The access that the agent started with or confirmed. Empty while a change has no answer. */
export const child_access = new WeakMap<BackendChild, StartAccess>();
/** The newest change of an agent, until its answer or its time limit. */
const newest_change = new WeakMap<
  BackendChild,
  { readonly access: StartAccess; readonly taken: Promise<boolean> }
>();

/** The mode of the program. Dangerous mode answers its questions, and does not change it. */
export const access_now = (
  host: { readonly options: Pick<ConversationCoreOptions, 'access_at_start'> },
  state: ConversationState,
  program = state.record.backend_key,
): StartAccess =>
  host.options.access_at_start?.(program, state.record.conversation_id) ?? {
    free: false,
  };

export const dangerous_mode_is_on = (host: {
  readonly options: Pick<ConversationCoreOptions, 'dangerous_mode'>;
}): boolean => host.options.dangerous_mode?.() === true;

/** The first two say the same. An older machine reads the first one only. */
export const start_access = (
  { free, mode }: StartAccess,
  { startsWithFullAccessUnlessTold }: BackendCapabilities['sessions'],
): { dangerous_mode: boolean } & ChangedAccess => ({
  dangerous_mode: free,
  ...(!free && startsWithFullAccessUnlessTold ? { asks_first: true } : {}),
  ...(mode === undefined ? {} : { mode }),
});

const same_access = (one: StartAccess | undefined, other: StartAccess): boolean =>
  one?.free === other.free && one.mode === other.mode;

/** A change without an answer can still arrive. The agent takes changes in the order sent. */
function send_change(
  host: Pick<SqliteProcessConversationSystem, 'native_operation'>,
  state: ConversationState,
  child: BackendChild,
  access: StartAccess,
  sessions: BackendCapabilities['sessions'],
): Promise<boolean> {
  child_access.delete(child);
  const taken = host
    .native_operation(() => child.change_access!(start_access(access, sessions)))
    .then(
      () => true,
      (error: unknown) => {
        console.error(
          `conversation ${state.record.conversation_id}: the running agent did not take its new access`,
          error,
        );
        return false;
      },
    )
    .then((confirmed) => {
      if (newest_change.get(child) === change) {
        newest_change.delete(child);
        if (confirmed) child_access.set(child, access);
      }
      return confirmed;
    });
  const change = { access, taken };
  newest_change.set(child, change);
  return taken;
}

/** False: only a new process can take the access of now. */
export async function take_current_access(
  host: Pick<SqliteProcessConversationSystem, 'options' | 'native_operation'>,
  state: ConversationState,
  child: BackendChild,
): Promise<boolean> {
  const { sessions } = host.options.backend_registry.require_live(
    state.reserved_turn?.new_session?.backend_key ?? state.record.backend_key,
  ).capabilities;
  if (!sessions.fixesAccessAtStart) return true;
  // The choice can change during the wait for an answer.
  while (true) {
    const access = access_now(host, state, state.reserved_turn?.new_session?.backend_key);
    let known = child_access.get(child);
    // The home restarted and kept this child. A program that takes changes can have a newer access
    // than its start says.
    if (known === undefined && !sessions.changesAccessWhileRunning) {
      const start = child.saved_start?.();
      if (start)
        known = {
          free: sessions.startsWithFullAccessUnlessTold
            ? !start.asks_first
            : start.dangerous_mode === true,
          ...(start.mode === undefined ? {} : { mode: start.mode }),
        };
    }
    if (same_access(known, access)) return true;
    if (!sessions.changesAccessWhileRunning || child.change_access === undefined) return false;
    const on_its_way = newest_change.get(child);
    const taken = await (on_its_way !== undefined && same_access(on_its_way.access, access)
      ? on_its_way.taken
      : send_change(host, state, child, access, sessions));
    // A newer change decides, if there is one.
    if (!taken && !newest_change.has(child) && !child_access.has(child)) return false;
  }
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
