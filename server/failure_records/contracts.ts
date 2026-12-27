import type { DesktopFailureName, FailureEvent } from './view_contracts.d.ts';

export const MACHINE_FAILURES = {
  service_stopped: 'Regular Staff service stopped',
  service_restarted: 'Regular Staff service restarted',
  worker_start_failed: 'Worker start failed',
  worker_stop_failed: 'Worker stop failed',
  command_failed: 'Command failed',
};
export const DESKTOP_FAILURES = {
  update_failed: 'Update failed',
  update_interrupted: 'Update interrupted',
  screen_open_failed: 'Screen failed to open',
} satisfies Record<DesktopFailureName, string>;
export const FAILURE_NAMES = { ...MACHINE_FAILURES, ...DESKTOP_FAILURES };
export type MachineFailure = keyof typeof MACHINE_FAILURES;
export type FailureRecord = FailureEvent<keyof typeof FAILURE_NAMES>;
export interface FailureSource {
  client_kind: 'machine' | 'desktop';
  device_id: string;
  name: string;
  contact: 'present' | 'asleep' | 'not_heard_from' | 'refused' | 'never' | null;
  last_contact_at_ms: number | null;
  supported: boolean | null;
}
export type ReportFailure = (kind: MachineFailure, reason: string) => void;
