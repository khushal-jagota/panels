import type { DesktopServerStatus } from './contracts';

export const RETRY_POLL_MS = 500;
const RETRY_WAIT_MS = 60_000;

function sameRelease(status: DesktopServerStatus): boolean {
  const attempt = status.attempt;
  return attempt?.state === 'failed' && !attempt.rollback_failed && status.app_sha === attempt.from_sha &&
    (!status.available || status.available.app_sha === attempt.to_sha);
}

export function retryAllowed(status: DesktopServerStatus): boolean {
  return sameRelease(status) && status.state !== 'check_unavailable' && status.writes_admitted &&
    status.card?.experience?.failure?.previous_version_available !== false && status.allowed_actions.includes('retry');
}

// The installer records failure before writes reopen. Zero ends the wait for this attempt.
export function retryDeadline(status: DesktopServerStatus, previous: number | undefined, now: number): number {
  if (status.state !== 'failed' || !sameRelease(status) || retryAllowed(status)) return 0;
  return previous ?? now + RETRY_WAIT_MS;
}
