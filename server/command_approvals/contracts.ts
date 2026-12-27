import type { Principal } from '../core/contracts.ts';

/** `declined` is a "No". `refused` is a "No" that stopped a stage, so its next try asks again. */
export type ApprovalState = 'waiting' | 'allowed' | 'declined' | 'refused';
export interface CommandOwner {
  readonly kind: 'ticket_command' | 'worker_type_command' | 'watch_script' | 'chart_script';
  /** The ID of the Ticket, the Worker type, the watch script or the source. */
  readonly owner_id: string;
}
export interface CommandText {
  readonly name: string;
  readonly text: string;
  readonly secret_names: readonly string[];
  /** Stands for the whole command. Another text has another one. */
  readonly sha256: string;
}
export interface WaitingCommand extends CommandOwner {
  readonly approval_id: string;
  readonly sha256: string;
  /** Null if the command was found only at its run. */
  readonly author: Principal | null;
  readonly program: string | null;
}
