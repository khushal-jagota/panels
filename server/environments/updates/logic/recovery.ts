/**
 * The one decision about an update that stopped in the middle. The installer, the app at its
 * start, the running service and the trial check all ask it, and each does only its own part.
 */
import { is_record } from '../../../core/records.ts';

export interface RecoveryFacts {
  /** The update record as saved. `null` when there is none. */
  readonly record: Record<string, unknown> | null | 'unreadable';
  /** The attempt that the marker file names. `null` when writes have no update marker. */
  readonly marker: string | null;
  /** The release that the home's `app` link selects. `null` when it is not such a link. */
  readonly selected_sha: string | null;
}
export type RecoveryAction =
  | { readonly action: 'nothing' }
  /** The update has its result. Only the marker is left. */
  | { readonly action: 'open_writes' }
  /** The installer changed nothing. Record the failure, then open writes. */
  | { readonly action: 'fail_and_open' }
  /** The new app is selected without a result. Put back the data, then the previous app. */
  | {
      readonly action: 'restore_previous';
      readonly attempt_id: string;
      readonly from_sha: string;
      readonly to_sha: string;
      readonly backup: string | null;
    }
  /** The previous app is selected with its data. It must pass its check before writes open. */
  | {
      readonly action: 'check_previous';
      readonly attempt_id: string;
      readonly from_sha: string;
      /** The record already says that the previous app is back. */
      readonly return_recorded: boolean;
      readonly data_restored: boolean;
    }
  | {
      readonly action: 'keep_closed';
      readonly reason: string;
      /** False when the selected app can meet data that is not its own. */
      readonly app_may_start: boolean;
    };

const refuse = (reason: string): RecoveryAction => ({
  action: 'keep_closed',
  reason,
  app_may_start: false,
});

export function next_recovery_action(facts: RecoveryFacts): RecoveryAction {
  const { record, marker, selected_sha } = facts;
  if (record === 'unreadable') return refuse('The update record is unreadable');
  const ended: RecoveryAction = { action: marker === null ? 'nothing' : 'open_writes' };
  if (record === null) return ended;
  const steps = is_record(record.steps) ? record.steps : {};
  const recorded = (step: string): boolean => Object.hasOwn(steps, step);
  if (record.state === 'done' || record.state === 'failed')
    return marker !== null && recorded('rollback_failed')
      ? {
          action: 'keep_closed',
          reason: 'The return to the previous version failed',
          app_may_start: true,
        }
      : ended;
  if (record.state === 'preparing') return { action: 'fail_and_open' };

  const { attempt_id, from_sha, to_sha } = record;
  const backup = record.backup ?? null;
  if (
    record.state !== 'installing' ||
    typeof attempt_id !== 'string' ||
    typeof from_sha !== 'string' ||
    typeof to_sha !== 'string' ||
    (backup !== null && typeof backup !== 'string')
  )
    return refuse('The update record is not valid');
  if (marker !== attempt_id) return refuse('The update marker belongs to a different attempt');
  if (selected_sha === null || (selected_sha !== from_sha && selected_sha !== to_sha))
    return refuse('The selected release does not belong to the interrupted update');
  const has_data = backup !== null || record.snapshot_required === true;
  if (selected_sha === to_sha) {
    if (!recorded('installer_started'))
      return refuse('The new release is selected, but no installer started');
    if (has_data && backup === null)
      return refuse('The new release is selected without a recorded database snapshot');
    return { action: 'restore_previous', attempt_id, from_sha, to_sha, backup };
  }
  if (!recorded('installer_started')) return { action: 'fail_and_open' };
  const data_restored = recorded('rollback_database_restored');
  if (recorded('app_swapped') && has_data && !data_restored)
    return refuse('The previous release is selected without its recorded database restore');
  return {
    action: 'check_previous',
    attempt_id,
    from_sha,
    return_recorded: recorded('rollback_app_restored'),
    data_restored,
  };
}
