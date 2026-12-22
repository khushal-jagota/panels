import { PlannerError, type Principal } from '../core/contracts.ts';
import { observe_promise } from '../core/promise_observer.ts';
import { MANAGER_STOP_LIMIT_SECONDS } from './configuration.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { with_admission_lease } from '../runtime/admission_locks.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import {
  conversation_link_lock,
  run_recipient_lifecycle,
  read_agent_conversation,
} from '../runtime/conversation_start.ts';
import {
  archive_manager_rows,
  delete_manager_rows,
  hand_over_manager_work,
  manager_ticket_ids,
  preview_manager_deletion,
  read_manager,
  require_manager_can_archive,
  require_manager_can_delete,
  return_outside_reviews,
} from './data.ts';
import type { Manager, ManagerTicketFate, TicketHolder } from './contracts.ts';
import { CHIEF_HOLDER } from './contracts.ts';
import {
  with_manager_tickets_stopped,
  type StoppedManagerTickets,
} from '../tickets/manager_tickets_deletion.ts';
import type { QuarantinedFiles } from '../files/lifecycle.ts';
import {
  quarantine_manager_files,
  restore_quarantined_files,
  purge_quarantined_files,
} from '../files/lifecycle.ts';
/** Serialize Manager lifecycle operations across asynchronous conversation calls. */
class LifecycleLock {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await with_admission_lease(release, operation);
    } finally {
      release();
    }
  }
}
const locks = new Map<string, LifecycleLock>();
export function manager_lifecycle_lock(id: string): LifecycleLock {
  let lock = locks.get(id);
  if (!lock) {
    lock = new LifecycleLock();
    locks.set(id, lock);
  }
  return lock;
}

/**
 * One archive, restore, delete or question about a delete at a time. A message to the Manager does
 * not wait for this lock, so a refusal still comes at once while the Manager stops.
 */
export function run_manager_retirement<T>(id: string, operation: () => Promise<T>): Promise<T> {
  return conversation_link_lock(`retirement:manager:${id}`).run_lifecycle(operation);
}

/**
 * Stop the Manager for good or until a restore. Its fence stays up while the stop is not
 * confirmed, and an explicit retry proves it. After a confirmed stop, a refused write lifts the
 * fence, so the Manager stays usable. A stop that takes too long is a stop that is not confirmed.
 */
async function retire_manager<T>(
  system: ConversationSystem,
  database: Database,
  id: string,
  steps: {
    check: (sql: ReadSql) => Manager;
    reason: 'manager_archived' | 'manager_deleted';
    principal?: Principal;
    /** The agent keeps its link to the stopped conversation, so a restore continues it. */
    keep_conversation: boolean;
    commit: (tx: TransactionSql) => T;
    /** Runs in the same step as the commit, before any other work can. */
    committed?: () => void;
    /** Names a stop that failed in the words of the caller. */
    not_stopped?: (cause: unknown) => PlannerError;
  },
): Promise<T> {
  const not_stopped = (cause?: unknown) =>
    steps.not_stopped?.(cause) ??
    new PlannerError(
      'retry_later',
      'Regular Staff cannot confirm that the Manager stopped. Check the Manager before you try again.',
      { manager_id: id },
    );
  const deadline = performance.now() + MANAGER_STOP_LIMIT_SECONDS * 1000;
  const retirement = manager_lifecycle_lock(id).run(() =>
    run_recipient_lifecycle(`agent:manager_${id}`, async () => {
      database.read(steps.check);
      const target = { kind: 'manager' as const, id };
      const generation = database.write((tx) => begin_recipient_lifecycle(tx, target));
      release_admission_leases();
      let stopped: string | null = null;
      for (;;) {
        const agent_key = database.read((sql) => read_manager(sql, id).item.manager_agent_key);
        const current = read_agent_conversation(database, agent_key);
        if (current !== null && current !== stopped) {
          try {
            await system.kill(current, { reason: steps.reason, principal: steps.principal });
          } catch (error) {
            throw steps.not_stopped?.(error) ?? error;
          }
          stopped = current;
        }
        try {
          const outcome = database.write((tx) => {
            // A late proof archives and deletes nothing: the caller already heard that it failed.
            if (performance.now() >= deadline) throw not_stopped();
            steps.check(tx);
            const linked =
              tx.get<{ conversation_id: string | null }>(
                'SELECT conversation_id FROM agents WHERE agent_key=?',
                [agent_key],
              )?.conversation_id ?? null;
            if (linked !== null && linked !== stopped) return null;
            if (linked !== null && !steps.keep_conversation)
              tx.run('UPDATE agents SET conversation_id=NULL WHERE agent_key=?', [agent_key]);
            const value = steps.commit(tx);
            finish_recipient_lifecycle(tx, target, generation);
            return { value };
          });
          if (outcome) {
            steps.committed?.();
            return outcome.value;
          }
        } catch (error) {
          database.write((tx) => finish_recipient_lifecycle(tx, target, generation));
          throw error;
        }
      }
    }),
  );
  // Look a little after the deadline, so a write that was in time is never reported as a failure.
  const observed = await observe_promise(retirement, deadline - performance.now() + 100);
  if (observed.completed) return observed.value;
  throw not_stopped();
}

export function archive_manager(
  system: ConversationSystem,
  database: Database,
  id: string,
  options: { tickets_to: TicketHolder | null; principal: Principal; now: () => number },
): Promise<{ manager: Manager; moved_ticket_ids: string[] }> {
  const { tickets_to, principal } = options;
  return run_manager_retirement(id, () =>
    retire_manager(system, database, id, {
      check: (sql) => require_manager_can_archive(sql, id, principal, tickets_to),
      reason: 'manager_archived',
      principal,
      keep_conversation: true,
      commit: (tx) => archive_manager_rows(tx, id, { tickets_to, principal, now: options.now() }),
    }),
  );
}

export function delete_manager(
  system: ConversationSystem,
  database: Database,
  id: string,
  db_path: string,
  options: {
    principal: Principal;
    now: () => number;
    /** Without a choice, a Manager that has Tickets or measure sources stays. */
    tickets?: ManagerTicketFate | null;
  },
): Promise<{
  manager_id: string;
  title: string;
  moved_ticket_ids: string[];
  deleted_ticket_ids: string[];
}> {
  const { principal, now, tickets = null } = options;
  const holder = tickets?.kind === 'move' ? tickets.to : CHIEF_HOLDER;
  async function delete_with(own_tickets: StoppedManagerTickets | null) {
    let quarantined: QuarantinedFiles | null = null;
    let outcome;
    try {
      outcome = await retire_manager(system, database, id, {
        check: (sql) => require_manager_can_delete(sql, id, tickets),
        reason: 'manager_deleted',
        principal,
        keep_conversation: false,
        not_stopped: own_tickets?.manager_not_stopped,
        commit(tx) {
          const deleted_ticket_ids = own_tickets?.delete_rows(tx, now()) ?? [];
          let moved_ticket_ids: string[] = [];
          // A Ticket that arrived after the agreement was not agreed to. It moves to The Boss.
          if (tickets !== null)
            moved_ticket_ids = hand_over_manager_work(tx, id, 'all', {
              to: holder,
              principal,
              now: now(),
            });
          return_outside_reviews(tx, id, { principal, now: now() });
          const deleted = delete_manager_rows(tx, id);
          quarantined = quarantine_manager_files(db_path, id);
          return { ...deleted, moved_ticket_ids, deleted_ticket_ids };
        },
        committed: own_tickets?.committed,
      });
    } catch (error) {
      restore_quarantined_files(quarantined);
      throw error;
    }
    purge_quarantined_files(quarantined);
    return outcome;
  }
  return run_manager_retirement(id, async () => {
    const agreed = database.read((sql) => {
      require_manager_can_delete(sql, id, tickets);
      if (tickets?.kind !== 'delete') return null;
      const { confirmation } = preview_manager_deletion(sql, id);
      if (tickets.confirmation != null && tickets.confirmation !== confirmation)
        throw new PlannerError(
          'revision_conflict',
          "The Manager's Tickets changed, so nothing was deleted. Check the new numbers and try again.",
          { manager_id: id },
        );
      return manager_ticket_ids(sql, id);
    });
    if (agreed === null) return delete_with(null);
    return with_manager_tickets_stopped(
      { database, conversations: system, principal, manager_id: id, ticket_ids: agreed },
      delete_with,
    );
  });
}
