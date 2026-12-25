/** The access that a running agent works under, against the choice of the User. */
import type { BackendChild } from '../backends/contracts.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { has_full_access } from './answers.ts';
import type { ConversationState } from './state.ts';

export const child_full_access = new WeakMap<BackendChild, boolean>();

/** False: only a new process can take the access of now. */
export async function take_current_access(
  host: Pick<SqliteProcessConversationSystem, 'options' | 'native_operation'>,
  state: ConversationState,
  child: BackendChild,
): Promise<boolean> {
  const { fixesAccessAtStart, changesAccessWhileRunning, startsWithFullAccessUnlessTold } =
    host.options.backend_registry.require_live(state.record.backend_key).capabilities.sessions;
  if (!fixesAccessAtStart) return true;
  const full_access = has_full_access(host, state);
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

/** Programs that take a new access only at their start get it with the next message. */
export function change_access_of_running_agents(
  host: SqliteProcessConversationSystem,
): Promise<void>[] {
  return [...host.conversations.values()].flatMap((state) => {
    const { child } = state;
    return child === null || state.child_is_quarantined
      ? []
      : [take_current_access(host, state, child).then(() => {})];
  });
}
