/** The apps a person uses to reach their Regular Staff, and the home they reach. */
import type { MachineIcon } from '../machines/contracts.ts';

/** Agent machines and the command line are not apps, so the list leaves them out. */
export const LISTED_DEVICE_KINDS = ['ios', 'desktop', 'browser'] as const;
export type DeviceKind = (typeof LISTED_DEVICE_KINDS)[number];

export interface DeviceView {
  kind: DeviceKind;
  device_id: string;
  /** The name the app declared, or null from an app that declares none. */
  name: string | null;
  added_at: number;
  last_used_at: number;
  /** The app that asked for the list. It cannot remove itself. */
  this_device: boolean;
}

export interface DevicesView {
  /** Where Regular Staff lives. It is not removable. */
  home: { name: string; icon: MachineIcon };
  devices: DeviceView[];
}
