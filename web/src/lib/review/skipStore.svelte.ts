import type { ReviewSkipEntry, ReviewSkipMarks, ReviewSkipsResponse } from '../../../../server/review_skips/contracts.ts';
import { merge_entry } from '../../../../server/review_skips/logic/marks.ts';
import { PlannerFetchError } from '../api';
import { mutateJson } from '../mutate';
import type { ReviewHistoryKey } from '../navigation/contracts';
import { Outbox } from '../outbox/outbox.svelte';
import { limitSkips, parseSkips, SKIP_LIMIT, skipKey, stringifySkips } from './skips';

/** A repeat is safe without a question first: the server merges a skip with the one it has. */
export const reviewSkips = new Outbox<ReviewSkipEntry>({
  prefix: 'panels:outbox:review-skips:',
  // Older builds named the server by `installation_id`, which is new at each start of the server.
  olderPrefix: 'panels:review-skips-unsent:',
  read: parseSkips,
  write: stringifySkips,
  merge: merge_entry,
  limit: limitSkips,
  together: SKIP_LIMIT,
  send: (entries, options) =>
    mutateJson<ReviewSkipsResponse>('/api/review-skips', { method: 'POST', body: { entries }, ...options }),
  // The server checks each skip and names the one that it cannot read. Any other refusal is not about one skip.
  refused: (error) => {
    if (!(error instanceof PlannerFetchError) || !error.isPlannerError || error.status !== 400) return null;
    const index = (error.detail as { index?: unknown } | null | undefined)?.index;
    return typeof index === 'number' ? index : null;
  },
});

export function skipCard(server: string, { kind, id, marks }: ReviewHistoryKey & { marks: ReviewSkipMarks }): void {
  reviewSkips.add(server, skipKey({ kind, id }), { kind, id, marks, at: Date.now(), whole: true });
}
