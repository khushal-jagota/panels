export const MACHINE_ICONS = ['server', 'laptop', 'desktop', 'cloud'] as const;
export const MACHINE_COLORS = [
  'jade',
  'orchid',
  'sand',
  'cyan',
  'rose',
  'plum',
  'lime',
  'stone',
] as const;
export type MachineIcon = (typeof MACHINE_ICONS)[number];
export type MachineColor = (typeof MACHINE_COLORS)[number];
export interface Machine {
  machine_id: string;
  name: string;
  icon: MachineIcon;
  color: MachineColor;
  is_home: boolean;
}
/** The answer to each request of a removed machine. Its code then takes Regular Staff off it. */
export const MACHINE_REMOVED_CODE = 'machine_removed';
export interface KeptWorkView {
  /** The Ticket or the agent, with a name that a person knows. */
  title: string;
  path: string;
  reason: string;
}
export interface MachineView extends Machine {
  /** False for an "Add a machine" that nobody finished. */
  joined: boolean;
  /** Set when a restored home lists a machine that already deleted a part of Regular Staff. */
  removal_problem: string | null;
  available: boolean;
  running_workers: number | null;
  waiting_tickets: number;
  /** For a joined machine that is away: the line that gives it the address of this home. */
  server_address_command: string | null;
  works_alone: WorksAlone | null;
}
/** A login that a machine has a copy of. */
export interface CopiedLogin {
  service_name: string;
  account_name: string | null;
}
/** A machine that is away works with its copy of the connections until then. */
export interface WorksAlone {
  since_ms: number;
  until_ms: number;
}
export interface MachineCredentialGrant {
  machine_id: string;
  credential: string;
  issued_at_ms: number;
}
/** Work that a person must move before Remove, and that goes along when the machine is gone. */
export interface MachineWork {
  kind: 'ticket' | 'manager' | 'chief' | 'schedule';
  id: string;
  title: string;
  /** Such as "Backlog" or "Archived". */
  note: string | null;
  /** For an agent: its complete home still waits at the server, or only this machine has it. */
  home: 'server' | 'machine' | null;
  /** Null for a schedule, which starts nothing itself. */
  backend: string | null;
}
export type MachineRemovalCheck =
  | { state: 'checking' }
  | { state: 'stopped'; error: string }
  | { state: 'kept'; kept: KeptWorkView[]; count: number };
export interface MachineRemovalView {
  machine_id: string;
  name: string;
  platform: 'darwin' | 'linux';
  is_home: boolean;
  joined: boolean;
  available: boolean;
  last_seen_at_ms: number | null;
  works_alone: WorksAlone | null;
  /** The connections that this machine has a login of. */
  logins: CopiedLogin[];
  /** This machine has the folder of a server that moved away. Remove deletes it too. */
  had_server: boolean;
  work: MachineWork[];
  /** The other machines, and the agents of this work that each of them cannot run. */
  destinations: { machine_id: string; name: string; available: boolean; cannot_run: string[] }[];
  check: MachineRemovalCheck | null;
}
/** A removed machine that still holds work or logins. */
export interface RemovedMachineWithWork {
  machine_id: string;
  name: string;
  icon: MachineIcon;
  color: MachineColor;
  kept: KeptWorkView[];
  count: number;
  logins: CopiedLogin[];
  /** Regular Staff stopped there, but could not delete everything. It tries again. */
  erase_error: string | null;
}
