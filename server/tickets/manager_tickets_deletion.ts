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
import { WORKERS_STOP_LIMIT_SECONDS, WORKERS_STOPPED_TOGETHER } from './deletion_configuration.ts';
import { observe_promise } from '../core/promise_observer.ts';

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
  /** Workers that had a turn or a background task. The others lost nothing. */
  const interrupted = new Set<string>();
  /** `more` counts the other Workers that this delete tried to stop without a proof. */
  const refusal = (id: string, title: string, cause?: unknown, more = 0) =>
    nothing_deleted(
      `the Worker on Ticket "${title}"` +
        (more ? ` and ${more} more ${more === 1 ? 'Worker' : 'Workers'}` : ''),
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
    /** Stops that began and have no proof, the failed ones with their cause. */
    const unconfirmed = new Map<string, { title: string; cause?: unknown }>();
    let failed = false;
    async function stop_next(): Promise<void> {
      for (const id of waiting) {
        if (failed) return;
        const { ticket, working } = database.read((sql) => ({
          ticket: read_agreed(sql, id),
          working: busy_workspace_tickets(sql, { include_attempts: false }).has(id),
        }));
        if (ticket === null) continue;
        const { title, conversation_id } = ticket;
        if (conversation_id === null) {
          if (!busy.has(id)) continue;
          unconfirmed.set(id, { title });
          failed = true;
          return;
        }
        unconfirmed.set(id, { title });
        try {
          const worker = await conversations.stop_worker(conversation_id, id, {
            reason: 'ticket_deleted',
            principal,
          });
          unconfirmed.delete(id);
          stopped.set(id, { conversation_id, worker });
          if (working) interrupted.add(id);
        } catch (cause) {
          unconfirmed.set(id, { title, cause });
          failed = true;
        }
      }
    }
    const stops = Promise.all(Array.from({ length: WORKERS_STOPPED_TOGETHER }, stop_next));
    await observe_promise(stops, deadline - performance.now());
    const [first] = unconfirmed;
    if (first === undefined) return;
    // The stops that have no answer go on, but no other stop starts.
    failed = true;
    const [id, { title, cause }] = first;
    throw refusal(id, title, cause, unconfirmed.size - 1);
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

  const deadline = performance.now() + WORKERS_STOP_LIMIT_SECONDS * 1000;
  async function lock_from(index: number): Promise<T> {
    const id = ticket_ids[index];
    if (id !== undefined)
      return run_recipient_lifecycle(`ticket:${id}`, async () => {
        // Another restart or delete of this Ticket held it too long. The caller is gone by now.
        const late = performance.now() > deadline && database.read((sql) => read_agreed(sql, id));
        if (late) throw refusal(id, late.title);
        return lock_from(index + 1);
      });
    // Every Ticket is locked, so no message is on its way to one of them.
    const release = hold_tickets_for_deletion(
      database.read((sql) =>
        ticket_ids.flatMap((id) => {
          const ticket = read_agreed(sql, id);
          return ticket === null ? [] : [{ id, conversation_id: ticket.conversation_id }];
        }),
      ),
    );
    try {
      // Messages get their refusal now. They do not wait for the stops.
      release_admission_leases();
      await stop_workers();
      return await delete_with(tickets);
    } finally {
      release();
    }
  }
  return lock_from(0);
}
