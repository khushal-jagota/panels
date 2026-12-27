import type { RemovedMachineWithWork, WorksAlone } from "../../../../server/machines/contracts";
export const MACHINE_ICONS = ["server", "laptop", "desktop", "cloud"] as const;
export const MACHINE_COLORS = ["jade", "orchid", "sand", "cyan", "rose", "plum", "lime", "stone"] as const;
export type MachineIcon = typeof MACHINE_ICONS[number];
export type MachineColor = typeof MACHINE_COLORS[number];
export interface Machine {
  machine_id: string;
  name: string;
  icon: MachineIcon;
  color: MachineColor;
  is_home: boolean;
  joined: boolean;
  removal_problem?: string | null;
  available: boolean;
  running_workers: number | null;
  waiting_tickets: number;
  server_address_command?: string | null;
  works_alone?: WorksAlone | null;
}
export interface MachinesResponse { machines: Machine[]; removed_with_work: RemovedMachineWithWork[] }

/* Moving the server to another machine. These mirror `server/server_move/contracts.ts`. */
export type ServerMovePhase = "preparing" | "copying" | "paused" | "committing" | "moved" | "failed";
export const SERVER_MOVE_ACTIVE_PHASES: ReadonlySet<ServerMovePhase> = new Set(["preparing", "copying", "paused", "committing"]);
export interface ServerMoveRequest {
  readonly server_url: string;
  readonly port: number;
}
export interface ServerMoveView {
  readonly move_id: string;
  readonly target_machine_id: string;
  readonly server_url: string;
  readonly port: number;
  readonly phase: ServerMovePhase;
  readonly failure: string | null;
  /** One plain sentence about something that the person must still do, otherwise null. */
  readonly note: string | null;
  readonly started_at_ms: number;
  readonly updated_at_ms: number;
}
export interface ServerMoveResponse { move: ServerMoveView | null }
