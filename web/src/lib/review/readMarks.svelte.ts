import { PlannerFetchError } from '../api';
import { mutateJson } from '../mutate';
import { Outbox, type Entries } from '../outbox/outbox.svelte';
import { afterFailure } from './sendFailure';

/** "Mark read" in Review: all messages up to `through`, and the ones in `finished`. */
export type ReadMark = { conversationId: string; through: number; finished?: readonly number[]; at: number };

function parseMarks(saved: string | null): Entries<ReadMark> {
  try {
    const mark = JSON.parse(saved ?? 'null') as ReadMark | null;
    return mark && typeof mark.conversationId === 'string' && Number.isInteger(mark.through) && Number.isFinite(mark.at)
      && (mark.finished === undefined || Array.isArray(mark.finished) && mark.finished.every(Number.isInteger))
      ? { [mark.conversationId]: mark } : {};
  } catch {
    return {};
  }
}

/** The conversation routes refuse with a `detail` sentence, which becomes the message. A proxy's answer has none. */
function refusedByServer(error: unknown): boolean {
  return error instanceof PlannerFetchError && error.code === 'http_error' && error.message !== `HTTP ${error.status}`
    && afterFailure(new PlannerFetchError(error.message, error.code, { status: error.status, isPlannerError: true }), 0).do === 'give_back';
}

/** A repeat is safe without a question first: the server adds it to what is finished. */
export const readMarks = new Outbox<ReadMark>({
  prefix: 'panels:outbox:read-marks:',
  read: parseMarks,
  write: (marks) => JSON.stringify(Object.values(marks)[0]),
  merge: (held, next) => ({ ...held, through: Math.max(held.through, next.through), at: Math.max(held.at, next.at),
    finished: [...new Set([...held.finished ?? [], ...next.finished ?? []])] }),
  limit: (marks) => marks,
  together: 1,
  send: ([mark], options) =>
    mutateJson(`/api/conversation/conversations/${encodeURIComponent(mark!.conversationId)}/owner-read`,
      { method: 'POST', body: { through_sequence: mark!.through, finished_sequences: mark!.finished ?? [] }, ...options }),
  refused: (error) => (refusedByServer(error) ? 0 : null),
});

/** Only these messages. An earlier one still waits. */
export const messagesRead = (conversationId: string, finished: readonly number[]): ReadMark => ({ conversationId, through: 0, finished, at: Date.now() });
