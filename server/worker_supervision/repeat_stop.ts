/** A stop has its answer when the system accepted the kill. Until then it repeats. */
import { setTimeout as pause } from 'node:timers/promises';
import { CLEANUP_REPEAT_SECONDS, UNSENT_KILL_REPEAT_SECONDS } from './config.ts';

/** Only the caller waits. The signal ends the wait with the last failure. */
export async function repeat_until_killed(
  stop: () => Promise<void>,
  signal: AbortSignal,
  is_final: (error: unknown) => boolean = () => false,
): Promise<void> {
  for (
    let delay = UNSENT_KILL_REPEAT_SECONDS;
    ;
    delay = Math.min(delay * 2, CLEANUP_REPEAT_SECONDS)
  ) {
    try {
      return await stop();
    } catch (error) {
      if (signal.aborted || is_final(error)) throw error;
      await pause(delay * 1000, undefined, { signal }).catch(() => {});
      if (signal.aborted) throw error;
    }
  }
}
