export const WORKER_SWEEP_SECONDS = 1;
export const WORKER_SWEEP_TERM_SECONDS = 0.2;
export const WORKER_SWEEP_LIMIT_NOTICE =
  'Mac Worker cleanup is best effort: a process that clears REGULAR_STAFF_WORKER_JOB cannot be identified by this sweep.';
export const WORKER_JOB_ENVIRONMENT_KEY = 'PANELS_WORKER_JOB';

/**
 * This mode string is also embedded in the signed Mac executable, so old launchers are never
 * probed as a CLI.
 */
export const WORKER_LAUNCHER_MODE = '--panels-worker-spawn-v2';
export const WORKER_LAUNCHER_FALLBACK_NOTICE =
  'Mac Worker app launcher is unavailable or unusable. Starting through bare Node.';

/**
 * Nested start timers must derive from one budget so the inner process times out first and
 * records its own failure reason.
 */
export const APP_LAUNCHER_START_SECONDS = 30;
export interface AppLauncherStartBudget {
  readonly proxy: number;
  readonly app_attempt: number;
  readonly entry: number;
  readonly executor: number;
}
export function app_launcher_start_budget(
  seconds: number = APP_LAUNCHER_START_SECONDS,
): AppLauncherStartBudget {
  const entry = seconds / 6;
  const margin = seconds / 6;
  return { proxy: seconds, app_attempt: seconds / 2, entry, executor: seconds + entry + margin };
}
