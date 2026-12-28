import type { UpdateCardFacts } from '../../updates/view_contracts.d.ts';

// Released homes report a failed start before a slow Mac installer can claim the attempt.
export function late_installer_start(platform: string, detail: string | null) {
  return (
    platform === 'darwin' &&
    (detail === 'The installer did not start. The previous version kept running.' ||
      detail ===
        'The installer did not start in time, so nothing changed. Try again. If it fails again, restart the computer that Regular Staff runs on.')
  );
}

export async function can_repeat_retry(
  presses: number,
  late: { attempt_id: string; detail: string },
  previous: string,
  candidate: string,
  status: UpdateCardFacts | null,
  healthy: () => Promise<boolean>,
) {
  return (
    presses < 3 &&
    status?.app_sha === previous &&
    status.attempt?.attempt_id === late.attempt_id &&
    status.attempt.detail === late.detail &&
    !status.attempt.rollback_failed &&
    status.attempt.state === 'failed' &&
    status.attempt.to_sha === candidate &&
    status.available?.app_sha === candidate &&
    status.writes_admitted === true &&
    status.allowed_actions.includes('retry') &&
    (await healthy())
  );
}
