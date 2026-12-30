import { conversations_with_unsettled_messages } from '../../message_delivery/data/messages.ts';
import { state_holds_work_in_flight } from './state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

export function update_interrupted_work(
  host: SqliteProcessConversationSystem,
  machine_ids?: readonly string[],
): readonly string[] {
  const background = host.options.store.read_live_background_task_ids();
  // One question for all. A screen asks this after each change while an update waits.
  const unsettled = new Set(
    host.options.store.start_admission_database.read(conversations_with_unsettled_messages),
  );
  const working = [...host.conversations].filter(
    ([identity, state]) =>
      state_holds_work_in_flight(state, { has_unsettled_messages: unsettled.has(identity) }) ||
      background.has(identity),
  );
  const metadata = host.options.store.update_work_metadata(working.map(([identity]) => identity));
  const affected = machine_ids === undefined ? null : new Set(machine_ids);
  return [
    ...new Set(
      working
        .filter(
          // Work that no record places on a machine counts as interrupted.
          ([identity]) => {
            const machine_id = metadata.get(identity)?.[1];
            return affected === null || machine_id === undefined || affected.has(machine_id);
          },
        )
        .map(
          ([identity, state]) =>
            metadata.get(identity)?.[0] ?? `${state.record.backend_key} conversation`,
        ),
    ),
  ];
}
