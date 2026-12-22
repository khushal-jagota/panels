/** Delete the agreed Tickets of a Manager together with it: all of them in one write, or none. */
import type { ConversationSystem, StoppedWorker } from '../conversation/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { CHIEF, PlannerError, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { hand_over_sources } from '../measure_sources/responsibility.ts';
import { hold_tickets_for_deletion } from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { run_recipient_lifecycle } from '../runtime/conversation_start.ts';
import { busy_workspace_tickets } from '../ticket_workspaces/data.ts';
import { apply } from './core/apply.ts';
import { read_deletion_subject } from './data/index.ts';
import { WORKERS_STOPPED_TOGETHER } from './deletion_configuration.ts';

export interface StoppedManagerTickets {
  /** In the write that deletes the Manager. A Ticket that moved away stays. */
  delete_rows(tx: TransactionSql, now: number): string[];
  /** Call as soon as that write commits. */
  committed(): void;
  /** The Manager itself did not stop, so nothing goes. */
  manager_not_stopped(cause: unknown): PlannerError;
}

/** The refusal says what is true now: nothing is gone, and how many Workers this ended. */
function nothing_deleted(
  who: string,
  stopped: number,
  other: string,
  detail: Record<string, unknown>,
  cause: unknown,
): PlannerError {
  const next =
    stopped === 0
      ? 'Try again.'
      : stopped === 1
        ? `1 ${other}Worker stopped. Try again, or restart it.`
        : `${stopped} ${other}Workers stopped. Try again, or restart them.`;
  return new PlannerError(
    'retry_later',
    `Nothing was deleted, because Regular Staff cannot confirm that ${who} stopped. ${next}`,
    detail,
    { cause },
  );
}

/**
 * Stop the Workers of these Tickets, then run the write that deletes them. Until it ends, the
 * Tickets take no message and start no work, and a restart or a move of one waits.
 */
export async function with_manager_tickets_stopped<T>(
  target: {
    database: Database;
    conversations: ConversationSystem;
    principal: Principal;
    manager_id: string;
    /** In one order for every caller, so two deletes never wait for each other. */
    ticket_ids: readonly string[];
  },
  delete_with: (tickets: StoppedManagerTickets) => Promise<T>,
): Promise<T> {
  const { database, conversations, principal, manager_id, ticket_ids } = target;
  const stopped = new Map<string, { conversation_id: string; worker: StoppedWorker }>();
  /** Workers that were in a turn. The others lost nothing. */
  const interrupted = new Set<string>();
  const refusal = (id: string, title: string, cause?: unknown) =>
    nothing_deleted(
      `the Worker on Ticket "${title}"`,
      interrupted.size - Number(interrupted.has(id)),
      'other ',
      { ticket_id: id },
      cause,
    );
  /** Null for a Ticket that moved away or is gone. */
  const read_agreed = (sql: ReadSql, id: string) => {
    if (!sql.get('SELECT 1 FROM tickets WHERE id=? AND manager_id=?', [id, manager_id]))
      return null;
    return read_deletion_subject(sql, id);
  };

  async function stop_workers(): Promise<void> {
    const busy = database.read((sql) => busy_workspace_tickets(sql));
    const waiting = ticket_ids.values();
    let failure: { id: string; title: string; cause?: unknown } | undefined;
    async function stop_next(): Promise<void> {
      for (const id of waiting) {
        if (failure) return;
        const ticket = database.read((sql) => read_agreed(sql, id));
        if (ticket === null) continue;
        const { title, conversation_id } = ticket;
        if (conversation_id === null) {
          if (busy.has(id)) failure ??= { id, title };
          continue;
        }
        try {
          const in_turn = await conversations.is_running(conversation_id);
          const worker = await conversations.stop_worker(conversation_id, id, {
            reason: 'ticket_deleted',
            principal,
          });
          stopped.set(id, { conversation_id, worker });
          if (in_turn) interrupted.add(id);
        } catch (cause) {
          failure ??= { id, title, cause };
        }
      }
    }
    await Promise.all(Array.from({ length: WORKERS_STOPPED_TOGETHER }, stop_next));
    if (failure) throw refusal(failure.id, failure.title, failure.cause);
  }

  let deleted: string[] = [];
  const tickets: StoppedManagerTickets = {
    delete_rows(tx, now) {
      deleted = [];
      const busy = busy_workspace_tickets(tx);
      // A stopped step can still own its attempt. Setup, open turns and tasks must be gone.
      const busy_after_stop = busy_workspace_tickets(tx, { include_attempts: false });
      for (const id of ticket_ids) {
        const ticket = read_agreed(tx, id);
        if (ticket === null) continue;
        requireAbove(tx, principal, { kind: 'ticket', id });
        const proof = stopped.get(id);
        if (
          ticket.conversation_id !== (proof?.conversation_id ?? null) ||
          (proof ? busy_after_stop : busy).has(id)
        )
          throw refusal(id, ticket.title);
        try {
          proof?.worker.check_still_stopped(tx);
        } catch (cause) {
          throw refusal(id, ticket.title, cause);
        }
        hand_over_sources(tx, { kind: 'ticket', id }, CHIEF, now);
        apply(tx, 'delete', id, { principal, now, even_while_running: true });
        deleted.push(id);
      }
      return deleted;
    },
    committed() {
      for (const id of deleted) stopped.get(id)?.worker.retire_conversation();
    },
    manager_not_stopped: (cause) =>
      nothing_deleted('the Manager', interrupted.size, '', { manager_id }, cause),
  };

  const lock_from = (index: number): Promise<T> =>
    index < ticket_ids.length
      ? run_recipient_lifecycle(`ticket:${ticket_ids[index]}`, () => lock_from(index + 1))
      : (async () => {
          // Messages get their refusal now. They do not wait for the stops.
          release_admission_leases();
          await stop_workers();
          return delete_with(tickets);
        })();
  const release = hold_tickets_for_deletion(ticket_ids);
  try {
    return await lock_from(0);
  } finally {
    release();
  }
}
