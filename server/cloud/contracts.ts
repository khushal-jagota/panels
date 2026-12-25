import type { Duplex } from 'node:stream';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { MachinePresenceService } from '../executor/home_presence.ts';
import type { MachineRemovals } from '../machines/removal.ts';
import type { OfferedAgent } from '../shared/cloud.ts';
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
  /** The account that new boxes go to, or null until the person set up cloud computers. */
  account(sql: ReadSql): string | null;
  seller(account_id: string): BoxSeller;
  accept_link(stream: Duplex, machine_id: string): HomeLink;
  presence(machine_id: string): Promise<Pick<MachinePresenceService, 'fell_asleep'>>;
  readonly removals: Pick<MachineRemovals, 'remove' | 'gone' | 'view'>;
  readonly sign_ins: {
    use_on(tx: TransactionSql, machine_id: string): void;
    offers(): Promise<readonly OfferedAgent[]>;
  };
  /** Throws when the box did not become a joined machine. */
  set_up(box: EmptyBox): Promise<void>;
}
