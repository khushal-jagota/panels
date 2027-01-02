import { require_account } from '../agent_accounts/choice.ts';
import { require_home_sign_in } from '../agent_sign_ins/agents.ts';
import { isAbove, requireAbove } from '../core/authority/service.ts';
import { panels, workTarget } from '../core/authority/logic.ts';
/** Durable move progress; the existing move service remains the relocation authority. */
import { randomUUID } from 'node:crypto';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { cloud_computers, CLOUD_DESTINATION } from '../cloud/bound.ts';
import { require_cloud_on } from '../cloud/switch.ts';
import { read_present_machine, refuse_used_cloud_computer } from '../machines/data.ts';
import { read_manager } from '../managers/data.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { WorkMoveOperation, WorkMoveOwner, WorkMovePhase } from './contracts.ts';
import { recipients_that_need_a_first_prompt } from '../message_delivery/data/moved_messages.ts';
import { move_account, read_work, unfinished_work, work_move_status } from './data.ts';
import { move_work } from './service.ts';
import type { WorkMoveServices } from './service.ts';

export function read_operations(sql: ReadSql, operation_id?: string): WorkMoveOperation[] {
  return sql
    .all<{ operation_json: string }>(
      operation_id === undefined
        ? 'SELECT operation_json FROM work_move_operations ORDER BY started_at_ms DESC,operation_id'
        : 'SELECT operation_json FROM work_move_operations WHERE operation_id=?',
      operation_id === undefined ? [] : [operation_id],
    )
    .map((row) => JSON.parse(row.operation_json) as WorkMoveOperation);
}
export function visible_operations(
  sql: ReadSql,
  actor: Principal,
  operation_id?: string,
): WorkMoveOperation[] {
  const operations = read_operations(sql, operation_id);
  if (isAbove(sql, actor, panels)) return operations;
  return operations.flatMap((operation) => {
    const items = operation.items.filter((item) => isAbove(sql, actor, workTarget(item.owner)));
    return items.length ? [{ ...operation, items }] : [];
  });
}
/** Delivery events only inspect active moves, not retained operation history. */
export function read_active_operations(sql: ReadSql): WorkMoveOperation[] {
  return sql
    .all<{ operation_json: string }>(
      'SELECT operation_json FROM work_move_operations WHERE finished_at_ms IS NULL',
    )
    .map((row) => JSON.parse(row.operation_json) as WorkMoveOperation);
}
export function write_operation(tx: TransactionSql, operation: WorkMoveOperation): void {
  tx.run(
    'INSERT INTO work_move_operations(operation_id,started_at_ms,finished_at_ms,operation_json) VALUES(?,?,?,?) ON CONFLICT(operation_id) DO UPDATE SET finished_at_ms=excluded.finished_at_ms,operation_json=excluded.operation_json',
    [
      operation.operation_id,
      operation.started_at_ms,
      operation.finished_at_ms,
      JSON.stringify(operation),
    ],
  );
}
function owner_key(owner: WorkMoveOwner): string {
  return owner.kind === 'chief' ? 'chief' : `${owner.kind}:${owner.id}`;
}
export function set_phase(
  operation: WorkMoveOperation,
  index: number,
  phase: WorkMovePhase,
  now: number,
  failure_code?: string,
): void {
  const item = operation.items[index]!;
  if (item.phase === phase) return;
  if (phase === 'failed') {
    console.error(
      JSON.stringify({
        event: 'work_move_failed',
        operation_id: operation.operation_id,
        item: index,
        kind: item.owner.kind,
        phase: item.phase,
        failure_code,
      }),
    );
  }
  const previous = item.phases.at(-1);
  if (previous) previous.finished_at_ms = now;
  item.phase = phase;
  item.phases.push({
    phase,
    started_at_ms: now,
    finished_at_ms: phase === 'failed' || phase === 'complete' ? now : null,
  });
}
/** A process restart cannot safely replay a partially completed relocation. */
export function interrupt_operations(services: Pick<WorkMoveServices, 'database'>): void {
  services.database.write((tx) => {
    for (const operation of read_active_operations(tx)) {
      if (operation.finished_at_ms !== null) continue;
      const now = Date.now();
      for (const [index, item] of operation.items.entries()) {
        if (item.result !== null) continue;
        let moved = false;
        try {
          moved = read_work(tx, item.owner).machine_id === operation.machine_id;
        } catch {
          /* Removed work still receives an explicit failure. */
        }
        item.result = {
          owner: item.owner,
          title: item.title,
          machine_id: operation.machine_id,
          moved,
          error:
            'The server stopped before the move finished. Check the current machine and conversation, then retry the move or start a new conversation there.',
          ...(moved && item.note !== undefined ? { note: item.note } : {}),
        };
        set_phase(operation, index, 'failed', now, 'server_restart');
      }
      operation.finished_at_ms = now;
      write_operation(tx, operation);
    }
  });
}
function active_owners(sql: ReadSql): ReadonlyMap<string, WorkMoveOperation> {
  return new Map(
    read_active_operations(sql).flatMap((operation) =>
      operation.items
        .filter((item) => item.result === null)
        .map((item) => [owner_key(item.owner), operation] as const),
    ),
  );
}
export function create_operation(
  services: WorkMoveServices,
  machine_id: string,
  owner?: WorkMoveOwner,
): WorkMoveOperation {
  return services.database.write((tx) => {
    requireAbove(tx, services.principal, workTarget(owner));
    const to_cloud = machine_id === CLOUD_DESTINATION;
    if (to_cloud) refuse_without_setup(services.database, tx, owner);
    if (!to_cloud) {
      read_present_machine(tx, machine_id);
      if (owner === undefined || read_work(tx, owner).machine_id !== machine_id)
        refuse_used_cloud_computer(tx, machine_id);
    }
    if (owner === undefined && work_move_status(tx).move_everything_machine_id !== machine_id)
      throw new PlannerError(
        'validation',
        'Move everything is available on the new server machine after a successful server move.',
      );
    const owners = owner === undefined ? unfinished_work(tx) : [owner];
    const active = active_owners(tx);
    const conflict = owners
      .map((selected) => active.get(owner_key(selected)))
      .find((operation) => operation !== undefined);
    if (conflict)
      throw new PlannerError(
        'validation',
        'This work already has a move in progress. Follow its progress before another move.',
        conflict.machine_id === machine_id && (owner !== undefined || conflict.everything)
          ? { operation_id: conflict.operation_id }
          : {},
      );
    const destination = to_cloud ? cloud_computers(services.database).reserve(tx) : machine_id;
    return write_new_operation(tx, destination, owners, owner === undefined);
  });
}
/** The work stays on its old machine until the end of a move, so no card can ask for the setup. */
function refuse_without_setup(database: Database, tx: ReadSql, owner?: WorkMoveOwner): void {
  const cloud = cloud_computers(database);
  require_cloud_on(tx);
  if (owner !== undefined) {
    const work = read_work(tx, owner);
    const { backend } = work;
    const account_id = move_account(work);
    require_home_sign_in(backend);
    require_account(tx, backend, account_id, CLOUD_DESTINATION);
  }
  if (owner !== undefined && cloud.needs_setup(tx, move_account(read_work(tx, owner))))
    throw new PlannerError(
      'validation',
      'The cloud is not set up yet, so the work stays where it is. A person sets it up in Settings, Machines, Cloud, "Set up". Then try the move again.',
    );
}
export function write_new_operation(
  tx: TransactionSql,
  machine_id: string,
  owners: readonly WorkMoveOwner[],
  everything: boolean,
): WorkMoveOperation {
  const now = Date.now();
  const operation: WorkMoveOperation = {
    operation_id: randomUUID(),
    machine_id,
    everything,
    started_at_ms: now,
    finished_at_ms: null,
    items: owners.map((selected) => ({
      conversation_id: null,
      owner: selected,
      title: read_work(tx, selected).title,
      phase: 'queued',
      phases: [{ phase: 'queued', started_at_ms: now, finished_at_ms: null }],
      result: null,
    })),
  };
  write_operation(tx, operation);
  return operation;
}
/**
 * The server stopped or closed before moved messages had their new conversation. Finish each such
 * move. The messages of an archived Manager wait for its next start, and an ended Ticket gets no
 * new Worker.
 */
export function resume_moves_with_messages(database: Database): WorkMoveOperation[] {
  return database.write((tx) => {
    const active = active_owners(tx);
    const unfinished = new Set(unfinished_work(tx).map(owner_key));
    return recipients_that_need_a_first_prompt(tx).flatMap((recipient) => {
      const owner = (recipient.kind === 'chief' ? { kind: 'chief' } : recipient) as WorkMoveOwner;
      if (active.has(owner_key(owner))) return [];
      if (owner.kind === 'ticket' && !unfinished.has(owner_key(owner))) return [];
      if (owner.kind === 'manager' && read_manager(tx, owner.id).item.archived_at !== null)
        return [];
      return [write_new_operation(tx, read_work(tx, owner).machine_id, [owner], false)];
    });
  });
}
/** Setup reports carry the destination's actual recovery/start boundary. */
export function report_move_setup(
  tx: TransactionSql,
  conversation_id: string,
  step: string,
  now_ms: number,
): void {
  if (step !== 'preparing_workspace' && step !== 'starting_worker') return;
  for (const operation of read_active_operations(tx)) {
    if (operation.finished_at_ms !== null) continue;
    const index = operation.items.findIndex(
      (item) => item.conversation_id === conversation_id && item.result === null,
    );
    if (index < 0) continue;
    const item = operation.items[index]!;
    // A late preparation report must not move the screen backward.
    if (item.phase === 'starting' && step === 'preparing_workspace') return;
    set_phase(operation, index, step === 'starting_worker' ? 'starting' : 'recovering', now_ms);
    write_operation(tx, operation);
  }
}
export async function run_operation(
  services: WorkMoveServices,
  accepted: WorkMoveOperation,
  assert_open: () => void = () => {},
): Promise<void> {
  const update = (mutate: (operation: WorkMoveOperation) => void) =>
    services.database.write((tx) => {
      const operation = read_operations(tx, accepted.operation_id)[0]!;
      mutate(operation);
      write_operation(tx, operation);
    });
  for (const [index, item] of accepted.items.entries()) {
    let pending = false;
    const { failure_code, ...result } = await move_work(
      services,
      { owner: item.owner, machine_id: accepted.machine_id },
      (phase, conversation_id, delivery_pending, note) => {
        pending = delivery_pending ?? pending;
        assert_open();
        update((operation) => {
          if (operation.items[index]!.result !== null) return;
          if (conversation_id !== undefined)
            operation.items[index]!.conversation_id = conversation_id;
          if (note !== undefined) operation.items[index]!.note = note;
          set_phase(operation, index, phase, Date.now());
        });
      },
    );
    update((operation) => {
      if (pending || operation.items[index]!.result !== null) return;
      operation.items[index]!.result = result;
      set_phase(
        operation,
        index,
        result.error === null ? 'complete' : 'failed',
        Date.now(),
        failure_code,
      );
    });
  }
  update((operation) => {
    if (operation.items.every((item) => item.result !== null))
      operation.finished_at_ms = Date.now();
  });
}

/** Both HTTP hosts and the production producer lifecycle share this task owner. */
export class WorkMoveOperationRuntime {
  private readonly tasks = new Set<Promise<void>>();
  private closing = false;
  constructor(database: Database) {
    interrupt_operations({ database });
  }
  assert_open(): void {
    if (this.closing)
      throw new PlannerError(
        'validation',
        'The server stopped before the move finished. Check its destination and retry after restart.',
      );
  }
  submit(services: WorkMoveServices, operation: WorkMoveOperation): void {
    this.assert_open();
    const task = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
      run_operation(services, operation, () => this.assert_open()),
    );
    this.tasks.add(task);
    void task.then(
      () => this.tasks.delete(task),
      (error) => {
        this.tasks.delete(task);
        console.error('Work move operation failed', operation.operation_id, error);
      },
    );
  }
  seal(): void {
    this.closing = true;
  }
  settled(): Promise<void> {
    return Promise.allSettled([...this.tasks]).then(() => {});
  }
  close(stop: StopOptions): Promise<void> {
    this.seal();
    return observe_shutdown(
      this.settled(),
      stop,
      'Work move operations did not stop before the shutdown deadline.',
      ['work moves'],
    );
  }
}
const runtimes = new WeakMap<Database, WorkMoveOperationRuntime>();
export function work_move_runtime(database: Database): WorkMoveOperationRuntime {
  let runtime = runtimes.get(database);
  if (!runtime) {
    runtime = new WorkMoveOperationRuntime(database);
    runtimes.set(database, runtime);
  }
  return runtime;
}
