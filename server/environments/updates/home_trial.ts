import { dirname } from 'node:path';
import type { WriteAdmission } from '../write_admission.ts';
import { next_recovery_action } from './logic/recovery.ts';
import { read_update_files } from './recovery.ts';

/** A trial only observes fresh leases on the enrolled machine's local socket.
 * The first reply tells the machine to retry, without admitting any ordinary work.
 * Its next compatible lease from the same process proves it is still exchanging messages.
 */
export class HomeUpdateTrial {
  private replied_to: string | null = null;

  readonly attempt_id: string;
  private readonly admission: WriteAdmission;

  constructor(attempt_id: string, admission: WriteAdmission) {
    this.attempt_id = attempt_id;
    this.admission = admission;
  }

  get active(): boolean {
    return this.admission.writes_closed && this.admission.generation === 0;
  }

  observed(incarnation: string): void {
    if (this.active && this.replied_to === incarnation)
      this.admission.prepared_home_attempt = this.attempt_id;
  }

  replied(incarnation: string): void {
    if (this.active) this.replied_to = incarnation;
  }

  get prepared_attempt_id(): string | null {
    return this.active && this.admission.prepared_home_attempt === this.attempt_id
      ? this.attempt_id
      : null;
  }
}

export function read_home_trial(
  admission: WriteAdmission | undefined,
  revision: string | null,
): HomeUpdateTrial | null {
  if (!admission?.writes_closed || !revision || admission.path === null) return null;
  const next = next_recovery_action({
    ...read_update_files(dirname(admission.path)),
    selected_sha: revision,
  });
  // The new app is on trial until its installer records a result, and so is a returned one.
  return next.action === 'restore_previous' ||
    (next.action === 'check_previous' && next.return_recorded)
    ? new HomeUpdateTrial(next.attempt_id, admission)
    : null;
}
