import { forget } from '../conversation/account_readings/index.ts';
/** Remove a machine that answers, or say that a lost one is gone. */
import { now_ms } from '../executor/clock.ts';
import { keep_removal_reports } from '../agent_accounts/removal_notices.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { MailboxSettlements, WireValue } from '../executor/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type { WorkMoveOperation, WorkMoveOwner } from '../work_moves/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { copies_of, forget_copies, works_alone } from '../connections/copies.ts';
import { settle_commands_of_removed_machine } from '../executor/data/mailbox.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { machine_can_run, machine_driver_kinds } from '../executor/machine_drivers.ts';
import { machine_is_present } from '../tickets/locale_configuration.ts';
import { conversations_with_queues } from '../message_delivery/data/messages.ts';
import { supervisor_id } from '../managers/supervisors.ts';
import { read_work } from '../work_moves/data.ts';
import { read_awaited_home } from '../work_moves/homes_data.ts';
import { write_new_operation } from '../work_moves/operations.ts';
import {
  leave_removed_machine,
  pushed_branches,
  work_on_machine,
} from '../work_moves/removed_machine.ts';
import type {
  KeptWorkView,
  MachineRemovalCheck,
  MachineRemovalView,
  MachineWork,
  RemovedMachineWithWork,
} from './contracts.ts';
import { cloud_computers, CLOUD_DESTINATION } from '../cloud/bound.ts';
import { is_cloud_computer, read_cloud_computer } from '../cloud/data.ts';
import { conversation_machine_id } from './conversation_machine.ts';
import { move_schedules, schedules_on_machine } from '../schedules/machines.ts';
import { list_machines, machine_is_removed, read_machine, read_present_machine } from './data.ts';
import { executor_platform } from './executor_credentials.ts';

type KeptWork = WireValue<'KeptWork'>;
export interface MachineRemovalServices {
  readonly database: Database;
  readonly system: ConversationSystem;
  readonly registry: Pick<HomeExecutorRegistry, 'get' | 'kept_work' | 'server_moves'>;
  readonly now: () => number;
}
const refused = (message: string) => new PlannerError('validation', message);

export function machine_joined(sql: ReadSql, machine_id: string): boolean {
  return read_presence(sql, machine_id)?.identity != null;
}
function named_kept_work(sql: ReadSql, { items, count }: KeptWork) {
  const kept = items.map(({ owner_id, path, reason }): KeptWorkView => {
    const title =
      sql.get<{ title: string }>(
        'SELECT title FROM tickets WHERE id=? UNION ALL SELECT title FROM managers WHERE id=?',
        [owner_id, owner_id],
      )?.title ?? (owner_id ? 'Deleted task' : 'Regular Staff');
    return { title, path, reason };
  });
  return { kept, count };
}
function machine_work(sql: ReadSql, owner: WorkMoveOwner): MachineWork {
  const work = read_work(sql, owner);
  const record = work.record as { is_backlogged?: boolean; archived_at?: number | null };
  const id = owner.kind === 'ticket' ? owner.id : supervisor_id(owner);
  return {
    kind: owner.kind,
    id,
    title: work.title,
    note: record.is_backlogged ? 'Backlog' : record.archived_at != null ? 'Archived' : null,
    home:
      owner.kind === 'ticket' ? null : read_awaited_home(sql, id) !== null ? 'server' : 'machine',
    backend: work.backend,
  };
}
/** The machine cannot do or report anything from this write on. Its row stays for the history. */
function write_removal(tx: TransactionSql, machine_id: string, now: number): MailboxSettlements {
  tx.run('UPDATE machines SET removed_at_ms=?,kept_work_json=NULL WHERE machine_id=?', [
    now,
    machine_id,
  ]);
  const settled = settle_commands_of_removed_machine(tx, machine_id, now);
  tx.run(
    'UPDATE executor_child_assignments SET closed_at_ms=? WHERE closed_at_ms IS NULL AND executor_incarnation IN (SELECT executor_incarnation FROM executor_incarnations WHERE machine_id=?)',
    [now, machine_id],
  );
  tx.run(
    'DELETE FROM agent_launch_tokens WHERE conversation_id IN (SELECT conversation_id FROM machine_runs WHERE machine_id=?)',
    [machine_id],
  );
  tx.run("UPDATE machine_runs SET stop_state='closed' WHERE machine_id=?", [machine_id]);
  tx.run('UPDATE command_runs SET ended_at_ms=? WHERE machine_id=? AND ended_at_ms IS NULL', [
    now,
    machine_id,
  ]);
  forget(tx, { machine_id });
  for (const table of [
    'machine_presence',
    'conversation_native_timer_slots',
    'ticket_worker_setups',
  ])
    tx.run(`DELETE FROM ${table} WHERE machine_id=?`, [machine_id]);
  return settled;
}

export class MachineRemovals {
  private readonly services: MachineRemovalServices;
  private readonly checks = new Map<string, MachineRemovalCheck>();
  constructor(services: MachineRemovalServices) {
    this.services = services;
  }
  /** Null after the removal. */
  view(machine_id: string): MachineRemovalView | null {
    return this.services.database.read((sql) => {
      const machine = read_machine(sql, machine_id);
      if (machine_is_removed(sql, machine_id)) return null;
      const presence = read_presence(sql, machine_id);
      const available = machine_is_present(sql, now_ms(), machine_id);
      const last_seen_at_ms = presence?.last_contact_at_ms ?? null;
      const work = [
        ...work_on_machine(sql, machine_id).map((owner) => machine_work(sql, owner)),
        ...schedules_on_machine(sql, machine_id).map(({ id, name }) => ({
          kind: 'schedule' as const,
          id,
          title: name,
          note: null,
          home: null,
          backend: null,
        })),
      ];
      return {
        machine_id,
        name: machine.name,
        platform: executor_platform(sql, machine_id) as 'darwin' | 'linux',
        is_home: machine.is_home,
        joined: machine_joined(sql, machine_id),
        available,
        last_seen_at_ms,
        works_alone: available ? null : works_alone(sql, machine_id, last_seen_at_ms, now_ms()),
        logins: copies_of(sql, machine_id),
        had_server: presence?.lease?.holds_old_server === true,
        work,
        destinations: list_machines(sql)
          .filter(
            (other) => other.machine_id !== machine_id && machine_joined(sql, other.machine_id),
          )
          .map((other) => {
            const kinds = machine_driver_kinds(sql, other.machine_id);
            return {
              machine_id: other.machine_id,
              name: other.name,
              available: machine_is_present(sql, now_ms(), other.machine_id),
              cannot_run: work
                .filter(
                  ({ backend }) => backend !== null && !machine_can_run(kinds, backend as never),
                )
                .map(({ title }) => title),
            };
          }),
        check: this.checks.get(machine_id) ?? null,
      };
    });
  }
  /** What stops both ways out of the list. */
  private removable(sql: ReadSql, machine_id: string) {
    const machine = read_present_machine(sql, machine_id);
    if (machine.is_home)
      throw refused(`${machine.name} is the home of Regular Staff, so it cannot be removed.`);
    if (this.services.registry.server_moves())
      throw refused('The server moves now. Remove a machine after that.');
    return machine;
  }
  private require_no_work(sql: ReadSql, machine_id: string, name: string): void {
    const titles = [
      ...work_on_machine(sql, machine_id).map((owner) => read_work(sql, owner).title),
      ...schedules_on_machine(sql, machine_id).map((schedule) => `schedule ${schedule.name}`),
    ];
    if (titles.length)
      throw refused(
        `${name} still has open work: ${titles.join(', ')}. Move it to another machine first.`,
      );
  }
  /**
   * An unfinished "Add a machine" goes at once. Another machine first looks for work that only it
   * has. That can need minutes, so the view shows its result, and `finished` never fails.
   * A machine that is not `still_free` in the write of the removal stays as it is.
   */
  async remove(
    machine_id: string,
    still_free: (sql: ReadSql) => boolean = () => true,
  ): Promise<{ finished: Promise<void> }> {
    const { database, registry } = this.services;
    const joined = database.read((sql) => {
      const { name } = this.removable(sql, machine_id);
      this.require_no_work(sql, machine_id, name);
      if (!machine_joined(sql, machine_id)) return false;
      if (!machine_is_present(sql, now_ms(), machine_id))
        throw refused(`${name} is away. Turn it on, then remove it.`);
      if (read_presence(sql, machine_id)?.lease?.removes_itself !== true)
        throw refused(`Update the machine code on ${name} before you remove it.`);
      return true;
    });
    if (!joined) {
      await this.finish(machine_id, still_free);
      return { finished: Promise.resolve() };
    }
    if (this.checks.get(machine_id)?.state === 'checking') return { finished: Promise.resolve() };
    this.checks.set(machine_id, { state: 'checking' });
    const finished = registry
      .kept_work(machine_id)
      .then(async (kept) => {
        if (kept.count)
          this.checks.set(machine_id, {
            state: 'kept',
            ...database.read((sql) => named_kept_work(sql, kept)),
          });
        else await this.finish(machine_id, still_free);
      })
      .catch((error: unknown) => {
        this.checks.set(machine_id, {
          state: 'stopped',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return { finished };
  }
  /** The work that only this machine has. The machine must answer. */
  async kept_work(machine_id: string): Promise<{ kept: KeptWorkView[]; count: number }> {
    const kept = await this.services.registry.kept_work(machine_id);
    return this.services.database.read((sql) => named_kept_work(sql, kept));
  }
  /** The caller asked the person about the work that only this machine has. */
  async finish(machine_id: string, still_free: (sql: ReadSql) => boolean = () => true) {
    const { database } = this.services;
    const settled = database.write((tx) => {
      if (!still_free(tx)) return null;
      // It answers, so it hears of the removal and deletes its files. The disk of a cloud computer
      // goes with its box, which the seller still has to delete.
      if (!is_cloud_computer(tx, machine_id)) forget_copies(tx, machine_id);
      // Work can come to the machine while it checks.
      this.require_no_work(tx, machine_id, this.removable(tx, machine_id).name);
      return this.end_runs(tx, machine_id);
    });
    this.checks.delete(machine_id);
    if (settled !== null) await this.end_conversations(machine_id, settled, new Set());
  }
  private end_runs(tx: TransactionSql, machine_id: string) {
    const conversations = tx
      .all<{ conversation_id: string }>(
        "SELECT conversation_id FROM machine_runs WHERE machine_id=? AND stop_state<>'closed'",
        [machine_id],
      )
      .map((row) => row.conversation_id);
    // A message can also wait for a conversation that runs nothing, such as one of a done Ticket.
    conversations.push(
      ...conversations_with_queues(tx).filter(
        (id) => conversation_machine_id(tx, id) === machine_id,
      ),
    );
    return { conversations, settled: write_removal(tx, machine_id, now_ms()) };
  }
  /** The removal is saved, so a failure here must not stop the start of the work elsewhere. */
  private async end_conversations(
    machine_id: string,
    { conversations, settled }: ReturnType<MachineRemovals['end_runs']>,
    moved: ReadonlySet<string>,
  ): Promise<void> {
    const { registry, system } = this.services;
    const failed = (error: unknown) =>
      console.error(`Could not end a conversation of the removed machine ${machine_id}`, error);
    await registry.get(machine_id)?.machine_removed(settled).catch(failed);
    await Promise.all(
      [...new Set([...conversations, ...moved])].map((id) =>
        system.leave_removed_machine(id, { for_good: moved.has(id) }).catch(failed),
      ),
    );
  }
  /**
   * One write records the new machine of all work and closes the lost machine, so no moment has
   * two machines at work on one Ticket. A new cloud computer can be the destination. The caller runs the operation, which starts the work.
   */
  async gone(machine_id: string, destination_id: string | null): Promise<WorkMoveOperation | null> {
    const { database, now } = this.services;
    const check = (sql: ReadSql) => {
      const { name } = this.removable(sql, machine_id);
      if (machine_is_present(sql, now_ms(), machine_id))
        throw refused(`${name} answers again. Use Remove.`);
      const cloud = read_cloud_computer(sql, machine_id);
      if (cloud !== null && cloud.problem?.kind !== 'lost')
        throw refused('This cloud computer is not lost.');
      const owners = work_on_machine(sql, machine_id);
      if (owners.length || schedules_on_machine(sql, machine_id).length) {
        if (destination_id === null) throw refused('Choose a machine for the work.');
        if (destination_id === machine_id) throw refused('Choose another machine for the work.');
        if (destination_id !== CLOUD_DESTINATION) {
          const destination = read_present_machine(sql, destination_id);
          if (!machine_joined(sql, destination_id) || is_cloud_computer(sql, destination_id))
            throw refused(`${destination.name} did not join yet.`);
        }
      }
      return owners;
    };
    const pushed = await pushed_branches(database, database.read(check));
    const { operation, moved, ended } = database.write((tx) => {
      const owners = check(tx);
      const moved = new Set<string>();
      const destination =
        destination_id === CLOUD_DESTINATION && owners.length
          ? cloud_computers(database).reserve(tx)
          : destination_id;
      for (const owner of owners) {
        const { conversation_id } = read_work(tx, owner);
        if (conversation_id !== null) moved.add(conversation_id);
        leave_removed_machine(tx, owner, destination!, pushed, now());
      }
      if (destination !== null) move_schedules(tx, machine_id, destination);
      const ended = this.end_runs(tx, machine_id);
      // An archived Manager starts only after a restore.
      const starting = owners.filter((owner) => machine_work(tx, owner).note !== 'Archived');
      const operation: WorkMoveOperation | null = starting.length
        ? write_new_operation(tx, destination!, starting, false)
        : null;
      return { operation, moved, ended };
    });
    this.checks.delete(machine_id);
    await this.end_conversations(machine_id, ended, moved);
    return operation;
  }
}
/**
 * The only thing that the server takes from a removed machine. An empty report ends the notice.
 * A restored home can list the machine again. Then only its half-done removal is kept.
 */
export function record_kept_work(
  tx: TransactionSql,
  machine_id: string,
  { account_folders = [], ...kept }: KeptWork,
): void {
  if (!machine_is_removed(tx, machine_id) && kept.erase_error === undefined) return;
  // It deleted its copy before it looked for work, so each report says that no login is left there.
  forget_copies(tx, machine_id);
  keep_removal_reports(tx, machine_id, account_folders, Math.floor(now_ms() / 1000));
  tx.run('UPDATE machines SET kept_work_json=? WHERE machine_id=?', [
    kept.count || kept.erase_error !== undefined ? JSON.stringify(kept) : null,
    machine_id,
  ]);
}
/** For each machine on the list that a restored home does not know as removed. */
export function removal_problems(sql: ReadSql): ReadonlyMap<string, string> {
  return new Map(
    sql
      .all<{ machine_id: string; problem: string }>(
        "SELECT machine_id,json_extract(kept_work_json,'$.erase_error') AS problem FROM machines WHERE removed_at_ms IS NULL AND kept_work_json IS NOT NULL",
      )
      .map((row) => [row.machine_id, row.problem]),
  );
}
/** A person ended the logins at the services, so the notice goes. */
export function logins_ended(tx: TransactionSql, machine_id: string): void {
  if (!machine_is_removed(tx, machine_id)) throw refused('Remove this machine first.');
  forget_copies(tx, machine_id);
}
export function removed_machines_with_work(sql: ReadSql): RemovedMachineWithWork[] {
  return sql
    .all<{ machine_id: string; kept_work_json: string | null }>(
      'SELECT machine_id,kept_work_json FROM machines WHERE removed_at_ms IS NOT NULL ORDER BY name,machine_id',
    )
    .flatMap(({ machine_id, kept_work_json }) => {
      // Regular Staff still deletes the box of a cloud computer, and its disk with it.
      const logins = is_cloud_computer(sql, machine_id) ? [] : copies_of(sql, machine_id);
      if (kept_work_json === null && !logins.length) return [];
      const { name, icon, color } = read_machine(sql, machine_id);
      const report: KeptWork = kept_work_json
        ? (JSON.parse(kept_work_json) as KeptWork)
        : { items: [], count: 0 };
      return {
        machine_id,
        name,
        icon,
        color,
        ...named_kept_work(sql, report),
        logins,
        erase_error: report.erase_error ?? null,
      };
    });
}
