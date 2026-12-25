/** Cloud computers: one for each Ticket or Manager that runs in the cloud. It comes and goes with its owner. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import type { CloudView, OfferedAgent } from '../shared/cloud.ts';
import type { CloudParts } from './contracts.ts';
import { insert_cloud_computer } from './data.ts';
import { CloudLife } from './life/index.ts';
import { cloud_view } from './view.ts';

export type { CloudParts } from './contracts.ts';

export class CloudComputers {
  private readonly parts: CloudParts;
  private readonly life: CloudLife;
  constructor(parts: CloudParts) {
    this.parts = parts;
    this.life = new CloudLife(parts);
  }
  /** The machine for one Ticket or Manager, which names it in the same write. Its box is made when work waits. */
  reserve(tx: TransactionSql): string {
    const machine_id = insert_cloud_computer(tx, this.parts.account(tx), now_ms());
    this.parts.sign_ins.use_on(tx, machine_id);
    this.life.reserved_now(machine_id);
    return machine_id;
  }
  /** Ends when the machine answers, and does nothing for a machine that is no cloud computer. */
  awake(machine_id: string): Promise<void> {
    return this.life.awake(machine_id);
  }
  view(sql: ReadSql, machine_id: string): CloudView | null {
    return cloud_view(sql, machine_id, this.parts.account);
  }
  offers(): Promise<readonly OfferedAgent[]> {
    return this.parts.sign_ins.offers();
  }
  try_again(machine_id: string): void {
    this.life.try_again(machine_id);
  }
  start(): void {
    this.life.start();
  }
  stop(): void {
    this.life.stop();
  }
  settled(): Promise<void> {
    return this.life.settled();
  }
}
