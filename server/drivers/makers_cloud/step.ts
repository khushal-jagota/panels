/** The next step with the cloud task. Nothing is remembered between two steps except these facts. */
import type { Facts } from './record/index.ts';

/** How long the task of an unknown start can still show itself. */
export const UNKNOWN_START_MS = 10 * 60_000;
const START_TRIES = 2;

export type Step = 'start' | 'find_start' | 'start_again' | 'give_up_start' | 'send' | 'read';

export function next_step(
  { task, open }: Facts,
  { now_ms, can_find }: { now_ms: number; can_find: boolean },
): Step | null {
  if (task === null) return 'start';
  if (!('id' in task)) {
    if (can_find && now_ms - task.began_ms < UNKNOWN_START_MS) return 'find_start';
    return task.tries < START_TRIES ? 'start_again' : 'give_up_start';
  }
  if (open === null) return null;
  return open.sent ? 'read' : 'send';
}
