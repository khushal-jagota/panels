import type { DesktopServerStatus } from './contracts';

export const RETRY_POLL_MS = 500;
const RETRY_WAIT_MS = 60_000;

// Zero ends the wait for this attempt, even if a later check loses contact.
export function retryDeadline(status: DesktopServerStatus, previous: number | undefined, now: number): number | undefined {
  const attempt = status.attempt;
  if (status.state !== 'failed' || attempt?.state !== 'failed' ||
    status.app_sha !== attempt.from_sha || status.allowed_actions.includes('retry') ||
    (status.available && status.available.app_sha !== attempt.to_sha)) return 0;
  if (!status.card?.experience?.failure?.previous_version_available || !status.writes_admitted)
    return previous === undefined ? undefined : 0;
  return previous ?? now + RETRY_WAIT_MS;
}
