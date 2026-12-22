import { PlannerError, type Principal } from '../core/contracts.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { with_admission_lease } from '../runtime/admission_locks.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { run_recipient_lifecycle, read_agent_conversation } from '../runtime/conversation_start.ts';
import {
  archive_manager_rows,
  delete_manager_rows,
  hand_over_manager_work,
  manager_ticket_ids,
  read_manager,
  require_manager_can_archive,
  require_manager_can_delete,
} from './data.ts';
import type { Manager, ManagerTicketFate, TicketHolder } from './contracts.ts';
import { CHIEF_HOLDER } from './contracts.ts';
import { hand_over_sources } from '../measure_sources/responsibility.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { delete_ticket } from '../tickets/deletion.ts';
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
 * Stop the Manager for good or until a restore. Its fence stays up while the stop is not
 * confirmed, and an explicit retry proves it. After a confirmed stop, a refused write lifts the
 * fence, so the Manager stays usable.
 */
function retire_manager<T>(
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
  },
): Promise<T> {
  return manager_lifecycle_lock(id).run(() =>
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
          await system.kill(current, { reason: steps.reason, principal: steps.principal });
          stopped = current;
        }
        try {
          const outcome = database.write((tx) => {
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
          if (outcome) return outcome.value;
        } catch (error) {
          database.write((tx) => finish_recipient_lifecycle(tx, target, generation));
          throw error;
        }
      }
    }),
  );
}

export function archive_manager(
  system: ConversationSystem,
  database: Database,
  id: string,
  options: { tickets_to: TicketHolder | null; principal: Principal; now: () => number },
): Promise<{ manager: Manager; moved_ticket_ids: string[] }> {
  const { tickets_to, principal } = options;
  return retire_manager(system, database, id, {
    check: (sql) => require_manager_can_archive(sql, id, principal, tickets_to),
    reason: 'manager_archived',
    principal,
    keep_conversation: true,
    commit: (tx) => archive_manager_rows(tx, id, { tickets_to, principal, now: options.now() }),
  });
}

/**
 * Delete every Ticket of a Manager, newest first. The first Worker that does not stop ends the
 * work, so the Manager and its remaining Tickets stay.
 */
async function delete_manager_tickets(
  system: ConversationSystem,
  database: Database,
  manager_id: string,
  principal: Principal,
  now: () => number,
): Promise<string[]> {
  const deleted: string[] = [];
  for (;;) {
    const id = database.read((sql) => manager_ticket_ids(sql, manager_id))[0];
    if (id === undefined) return deleted;
    const title = database.write((tx) => {
      hand_over_sources(tx, { kind: 'ticket', id }, CHIEF_HOLDER, now());
      return read_ticket(tx, id).title;
    });
    try {
      await delete_ticket({ database, conversations: system, principal, id }, true, null, now);
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      throw new PlannerError(
        error.code,
        `The Manager stays, because Ticket "${title}" was not deleted. ${error.message}`,
        { ...error.detail, ticket_id: id, deleted_ticket_ids: deleted },
        { cause: error },
      );
    }
    deleted.push(id);
  }
}

export async function delete_manager(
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
  database.read((sql) => require_manager_can_delete(sql, id, tickets));
  const deleted_ticket_ids =
    tickets?.kind === 'delete'
      ? await delete_manager_tickets(system, database, id, principal, now)
      : [];
  const holder = tickets?.kind === 'move' ? tickets.to : CHIEF_HOLDER;
  let quarantined: QuarantinedFiles | null = null;
  let outcome: { manager_id: string; title: string; moved_ticket_ids: string[] };
  try {
    outcome = await retire_manager(system, database, id, {
      check: (sql) => require_manager_can_delete(sql, id, tickets),
      reason: 'manager_deleted',
      principal,
      keep_conversation: false,
      commit(tx) {
        let moved_ticket_ids: string[] = [];
        if (tickets !== null) {
          // A Ticket that arrived after its Manager's Tickets were deleted moves to The Boss.
          moved_ticket_ids = hand_over_manager_work(tx, id, 'all', {
            to: holder,
            principal,
            now: now(),
          });
        }
        quarantined = quarantine_manager_files(db_path, id);
        return { ...delete_manager_rows(tx, id), moved_ticket_ids };
      },
    });
  } catch (error) {
    restore_quarantined_files(quarantined);
    throw error;
  }
  purge_quarantined_files(quarantined);
  return { ...outcome, deleted_ticket_ids };
}
