/** Cloud computers: one for each Ticket or Manager that runs in the cloud. It comes and goes with its owner. */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import { machine_joined } from '../machines/removal.ts';
import type { CloudView, KeptCloudWork, OfferedAgent } from '../shared/cloud.ts';
import { read_work } from '../work_moves/data.ts';
import { work_on_machine } from '../work_moves/removed_machine.ts';
import { CLOUD_DESTINATION } from './bound.ts';
import type { CloudParts } from './contracts.ts';
import {
  accounts_connected,
  connected_account,
  insert_cloud_computer,
  is_cloud_computer,
  read_cloud_computer,
} from './data.ts';
import { CloudLife } from './life/index.ts';
import { cloud_is_on, require_cloud_on } from './switch.ts';
import { cloud_view } from './view.ts';

export type { CloudParts } from './contracts.ts';

export interface CloudDestination {
  readonly machine_id: string;
  readonly name: string;
  readonly ready: boolean;
}
/** A person waits for the answer. */
const ANSWER_MS = 60_000;

export class CloudComputers {
  private readonly parts: CloudParts;
  private readonly life: CloudLife;
  constructor(parts: CloudParts) {
    this.parts = parts;
    this.life = new CloudLife(parts);
  }
  /** The machine for one Ticket or Manager, which names it in the same write. Its box is made when work waits. */
  reserve(tx: TransactionSql): string {
    require_cloud_on(tx);
    const machine_id = insert_cloud_computer(tx, connected_account(tx), now_ms());
    this.parts.sign_ins.use_on(tx, machine_id);
    this.life.reserved_now(machine_id);
    return machine_id;
  }
  /** Ends when the machine answers, and does nothing for a machine that is no cloud computer. */
  awake(machine_id: string): Promise<void> {
    return this.life.awake(machine_id);
  }
  view(sql: ReadSql, machine_id: string): CloudView | null {
    return cloud_view(sql, machine_id);
  }
  async offers(only?: string): Promise<readonly OfferedAgent[]> {
    const { database, sign_ins } = this.parts;
    return database.read(cloud_is_on) ? sign_ins.offers(only) : [];
  }
  /** True until a person connected Fly.io and GitHub and signed this agent in. */
  needs_setup(sql: ReadSql, backend_key: string): boolean {
    return !accounts_connected(sql) || this.parts.sign_ins.state(sql, backend_key) !== 'signed_in';
  }
  /** The destination that people and agents can name, or null while cloud computers are off. */
  async destination(): Promise<CloudDestination | null> {
    const { database, sign_ins } = this.parts;
    const { on, connected } = database.read((sql) => ({
      on: cloud_is_on(sql),
      connected: accounts_connected(sql),
    }));
    if (!on) return null;
    const ready = connected && (await sign_ins.offers()).length > 0;
    return { machine_id: CLOUD_DESTINATION, name: 'Cloud', ready };
  }
  try_again(machine_id: string): void {
    this.life.try_again(machine_id);
  }
  /** For a computer that the seller lost. Its work starts again from what is pushed. */
  async start_new(machine_id: string): Promise<void> {
    const operation = await this.parts.removals.gone(machine_id, CLOUD_DESTINATION);
    if (operation !== null) this.parts.start_moved(operation);
  }
  /** What a deletion of this computer loses. Null for a machine that is no cloud computer. */
  async kept_work(machine_id: string): Promise<KeptCloudWork | null> {
    const facts = this.parts.database.read((sql) =>
      is_cloud_computer(sql, machine_id)
        ? { joined: machine_joined(sql, machine_id), owner: work_on_machine(sql, machine_id)[0] }
        : null,
    );
    if (facts === null) return null;
    if (!facts.joined) return { kept: [], count: 0 };
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => late.reject(new Error('It did not answer.')), ANSWER_MS);
    try {
      const { database, removals } = this.parts;
      // The home gave this computer up. A person who deletes it gets one more try to see its work.
      if (
        database.read((sql) => read_cloud_computer(sql, machine_id))?.problem?.kind ===
        'setup_failed'
      )
        this.life.try_again(machine_id);
      const asked = this.life.awake(machine_id, true).then(() => removals.kept_work(machine_id));
      return await Promise.race([asked, late.promise]);
    } catch (error) {
      console.warn(`Cannot check the work of cloud computer ${machine_id}`, error);
      const { owner } = facts;
      const title = owner
        ? this.parts.database.read((sql) => read_work(sql, owner).title)
        : 'Cloud';
      return { kept: [{ title, path: '', reason: 'could not be checked' }], count: 1 };
    } finally {
      clearTimeout(timer);
    }
  }
  /** `seen` is what the person agreed to lose. */
  async delete_with_work(machine_id: string, seen: KeptCloudWork): Promise<void> {
    const work = await this.kept_work(machine_id);
    if (work === null) return;
    if (!isDeepStrictEqual(work, { kept: seen.kept, count: seen.count }))
      throw new PlannerError(
        'revision_conflict',
        'The work on this computer changed. Check it again.',
        { ...work },
      );
    await this.delete_checked(machine_id);
  }
  /** The caller asked the person about `kept_work` directly before. */
  delete_checked(machine_id: string): Promise<void> {
    return this.parts.removals.finish(machine_id);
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
