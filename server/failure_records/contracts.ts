export const MACHINE_FAILURES = {
  service_stopped: 'Panels service stopped',
  service_restarted: 'Panels service restarted',
  worker_start_failed: 'Worker start failed',
  worker_stop_failed: 'Worker stop failed',
  command_failed: 'Command failed',
};
export const DESKTOP_FAILURES = {
  update_failed: 'Update failed',
  update_interrupted: 'Update interrupted',
  screen_open_failed: 'Screen failed to open',
};
export const FAILURE_NAMES = { ...MACHINE_FAILURES, ...DESKTOP_FAILURES };
export type MachineFailure = keyof typeof MACHINE_FAILURES;
export interface FailureRecord {
  at: number;
  kind: keyof typeof FAILURE_NAMES;
  reason: string;
  /** Cumulative per source, UTC minute, failure and reason. Retries reuse the count. */
  count: number;
}
export interface FailureSource {
  client_kind: 'machine' | 'desktop';
  device_id: string;
  name: string;
  contact: 'present' | 'asleep' | 'not_heard_from' | 'refused' | 'never' | null;
  last_contact_at_ms: number | null;
  supported: boolean | null;
}
export type ReportFailure = (kind: MachineFailure, reason: string) => void;
