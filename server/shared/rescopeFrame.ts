import type { CurrentViewSnapshot, ViewRescope } from './navigation.ts';

/**
 * `panels page preview` answers the live socket from HTTP snapshots, and the page accepts only a
 * `rescope` frame for a scope change.
 */
export function rescopeFromSnapshots(
  previous: CurrentViewSnapshot,
  next: CurrentViewSnapshot,
): ViewRescope {
  const { content, event: _event, mode: _mode, ...frame } = next;
  return {
    ...frame,
    event: 'rescope',
    previous_coverage: previous.coverage,
    previous_content_version: previous.content_version,
    evictions: previous.content.records.map(({ kind, id }) => ({ kind, id })),
    upserts: content.records,
    windows: content.windows,
    counts: content.counts,
    working_tickets: content.working_tickets,
  };
}
