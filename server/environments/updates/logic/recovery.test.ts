import { expect, it } from 'vitest';
import { next_recovery_action } from './recovery.ts';

const from_sha = 'a'.repeat(40),
  to_sha = 'b'.repeat(40);
const attempt = (steps: string[], change = {}) => ({
  attempt_id: 'one',
  state: 'installing',
  from_sha,
  to_sha,
  backup: '/snapshot',
  snapshot_required: true,
  steps: Object.fromEntries(['installer_started', ...steps].map((step) => [step, 'now'])),
  ...change,
});

// Risk: no order of steps leaves these states, so the killed installer cannot prove them. Each
// one must keep writes closed. Before this decision had one owner, only the start refused all.
it('keeps writes closed when the record, the marker and the release do not agree', () => {
  const refused = (
    record: ReturnType<typeof attempt> | 'unreadable',
    selected_sha: string | null,
  ) =>
    expect(next_recovery_action({ record, marker: 'one', selected_sha })).toMatchObject({
      action: 'keep_closed',
      app_may_start: false,
    });
  refused('unreadable', to_sha);
  refused(attempt(['app_swapped']), from_sha); // the previous app without its data
  refused(attempt([]), 'c'.repeat(40));
  refused(attempt([], { state: 'unknown' }), from_sha);
  refused(attempt([], { steps: {} }), to_sha); // the new app without an installer
  // A failed return needs a person, but its home can still start and show the reason.
  const failed = attempt(['rollback_failed'], { state: 'failed' });
  expect(
    next_recovery_action({ record: failed, marker: 'one', selected_sha: from_sha }),
  ).toMatchObject({ action: 'keep_closed', app_may_start: true });
});
