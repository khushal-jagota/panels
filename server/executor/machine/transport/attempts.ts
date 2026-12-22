import { OUTBOX_RETRY_INITIAL_SECONDS, TICKET_FILES_MAX_ATTEMPTS } from '../configuration.ts';
import { ExecutorHttpError } from './errors.ts';

/**
 * The home answered that it will never take this request as sent. A home from before the
 * file sync answers 404, and 408, 409 and 429 pass with time, so those retry.
 */
export function refused(error: unknown): boolean {
  return (
    error instanceof ExecutorHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409, 429].includes(error.status)
  );
}
/** Ends after the time, on an abort, or when `started` hands its end to another caller. */
export function pause(
  seconds: number,
  signal: AbortSignal,
  started: (end: () => void) => void = () => {},
): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, seconds * 1000);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
    started(done);
  });
}

/** Tries the files of a move again after a failure that can pass. The next move or start tries later. */
export async function with_attempts<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  failed: (error: unknown) => void,
  is_final: (error: unknown) => boolean = refused,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      signal.throwIfAborted();
      if (is_final(error) || attempt >= TICKET_FILES_MAX_ATTEMPTS) throw error;
      failed(error);
      await pause(OUTBOX_RETRY_INITIAL_SECONDS * 2 ** (attempt - 1), signal);
      signal.throwIfAborted();
    }
  }
}
