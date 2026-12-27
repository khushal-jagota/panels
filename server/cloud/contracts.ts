import type { Duplex } from 'node:stream';
import type { HomeSignInView } from '../agent_sign_ins/contracts.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { ReadSql, Database, TransactionSql } from '../core/database/contracts.ts';
import type { MachinePresenceService } from '../executor/home_presence.ts';
import type { MachineRemovals } from '../machines/removal.ts';
import type { OfferedAgent } from '../shared/cloud.ts';
import type { WorkMoveOperation, WorkMoveOwner } from '../work_moves/contracts.ts';
import type { BoxSeller } from './host/contracts.ts';

export interface HomeLink {
  /** Never fails. */
  readonly closed: Promise<unknown>;
  close(): void;
}
/** One empty box that becomes the computer of this machine. */
export interface EmptyBox {
  readonly seller: BoxSeller;
  readonly name: string;
  readonly machine_id: string;
  /** The machine code in the box reaches the home only through this link. */
  open_link(): Promise<void>;
  readonly signal: AbortSignal;
}
/** What the life of a box needs from the other parts of the home. */
export interface CloudParts {
  readonly database: Database;
  readonly changes: ChangeSignal;
  /** False while an update or a move holds the home. */
  writes_open(): boolean;
  seller(account_id: string): BoxSeller;
  accept_link(stream: Duplex, machine_id: string): HomeLink;
  presence(machine_id: string): Promise<Pick<MachinePresenceService, 'fell_asleep'>>;
  readonly removals: Pick<MachineRemovals, 'remove' | 'gone' | 'view' | 'kept_work' | 'finish'>;
  /** Starts what a new cloud computer took over. */
  start_moved(operation: WorkMoveOperation): void;
  /** Gives a Ticket that goes on a new computer in the place of a removed one. */
  replace(ticket_id: string): Promise<void>;
  readonly sign_ins: {
    use_on(tx: TransactionSql, machine_id: string): void;
    offers(only?: string): Promise<readonly OfferedAgent[]>;
    state(sql: ReadSql, backend_key: string): HomeSignInView['state'];
    signed_in_at_ms(sql: ReadSql, backend_key: string): number;
  };
  /** Tells the agent to go on with what its failed turn left. It does nothing for a repeated `message_id`. */
  continue_work(owner: WorkMoveOwner, conversation_id: string, message_id: string): Promise<void>;
  /**
   * Gets the machine code before a box exists, so a download that fails makes none. The function that
   * it gives throws when the box did not become a joined machine.
   */
  prepare_set_up(signal: AbortSignal): Promise<(box: EmptyBox) => Promise<void>>;
}
