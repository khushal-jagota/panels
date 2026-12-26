import { require_no_open_sending } from '../draft_proposals/filing.ts';
import { hand_over_sources } from '../measure_sources/responsibility.ts';
import { CHIEF, PlannerError, type Principal } from '../core/contracts.ts';
import type { AgentToStop } from '../message_delivery/data/lifecycles.ts';
import { with_admission_lease } from '../runtime/admission_locks.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { with_agents_stopped } from '../runtime/forced_stop.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_deletion_subject } from '../tickets/data/index.ts';
import { review_agents } from '../agent_identity/review_agents.ts';
import {
  archive_manager_rows,
  delete_manager_rows,
  hand_over_manager_work,
  manager_conversation_id,
  manager_ticket_ids,
  preview_manager_deletion,
  require_manager_can_archive,
  require_manager_can_delete,
  return_outside_reviews,
} from './data.ts';
import type { Manager, ManagerTicketFate } from './contracts.ts';
import { CHIEF_HOLDER } from './contracts.ts';
import type { QuarantinedFiles } from '../files/lifecycle.ts';
import {
  quarantine_manager_files,
  restore_quarantined_files,
  purge_quarantined_files,
  remove_moving_home,
} from '../files/lifecycle.ts';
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

function manager_agent(sql: ReadSql, id: string): AgentToStop {
  return { kind: 'manager', id, conversation_id: manager_conversation_id(sql, id) };
}
/** The Manager, the Worker of each of its Tickets, and each agent that reviews one. */
function manager_agents(sql: ReadSql, id: string): AgentToStop[] {
  return [
    manager_agent(sql, id),
    ...manager_ticket_ids(sql, id).flatMap((ticket_id): AgentToStop[] => [
      {
        kind: 'ticket',
        id: ticket_id,
        conversation_id: read_deletion_subject(sql, ticket_id).conversation_id,
      },
      ...review_agents(sql, ticket_id),
    ]),
  ];
}

/** Both take `run_manager_retirement` and no other lock, so a reset or a move cannot hold them. */
export function archive_manager(
  system: ConversationSystem,
  database: Database,
  id: string,
  options: { principal: Principal; now: () => number },
): Promise<Manager> {
  const { principal, now } = options;
  return run_manager_retirement(id, async () => {
    const agents = database.read((sql) => {
      require_manager_can_archive(sql, id, principal);
      return manager_agents(sql, id);
    });
    return with_agents_stopped(
      system,
      {
        agents,
        origin: { reason: 'manager_archived', principal },
        for_good: false,
      },
      () =>
        database.write((tx) => {
          require_manager_can_archive(tx, id, principal);
          return {
            // Each agent keeps its link to the stopped conversation, so a restore continues it.
            conversation_ids: manager_agents(tx, id).map((agent) => agent.conversation_id),
            value: archive_manager_rows(tx, id, { principal, now: now() }),
          };
        }),
    );
  });
}

/** The messages that waited for this restore go out after its save. */
export function deliver_after_restore(
  system: ConversationSystem,
  database: Database,
  id: string,
): void {
  for (const { conversation_id } of database.read((sql) => manager_agents(sql, id)))
    if (conversation_id !== null) system.deliver_waiting_messages(conversation_id);
}

export function delete_manager(
  system: ConversationSystem,
  database: Database,
  id: string,
  db_path: string,
  options: {
    principal: Principal;
    now: () => number;
    tickets?: ManagerTicketFate | null;
  },
): Promise<{
  manager_id: string;
  title: string;
  moved_ticket_ids: string[];
  deleted_ticket_ids: string[];
}> {
  const { principal, now, tickets = null } = options;
  return run_manager_retirement(id, async () => {
    const agents = database.read((sql): AgentToStop[] => {
      require_manager_can_delete(sql, id, tickets);
      if (tickets?.kind !== 'delete') return [manager_agent(sql, id)];
      const { confirmation } = preview_manager_deletion(sql, id);
      if (tickets.confirmation != null && tickets.confirmation !== confirmation)
        throw new PlannerError(
          'revision_conflict',
          "The Manager's Workers changed, so nothing was deleted. Check the new numbers and try again.",
          { manager_id: id },
        );
      for (const ticket_id of manager_ticket_ids(sql, id)) require_no_open_sending(sql, ticket_id);
      return manager_agents(sql, id);
    });
    const agreed = agents.flatMap((agent) => (agent.kind === 'ticket' ? [agent.id] : []));
    let quarantined: QuarantinedFiles | null = null;
    let saved = false;

    /** All of the agreed Tickets go with the Manager, or nothing goes. */
    function remove(tx: TransactionSql) {
      const o = { principal, now: now() };
      require_manager_can_delete(tx, id, tickets);
      const conversation_ids = [manager_conversation_id(tx, id)];
      const deleted_ticket_ids: string[] = [];
      for (const ticket_id of agreed) {
        // A Ticket that moved to another holder stays with it.
        if (!tx.get('SELECT 1 FROM tickets WHERE id=? AND manager_id=?', [ticket_id, id])) continue;
        conversation_ids.push(
          read_deletion_subject(tx, ticket_id).conversation_id,
          ...review_agents(tx, ticket_id).map((agent) => agent.conversation_id),
        );
        hand_over_sources(tx, { kind: 'ticket', id: ticket_id }, CHIEF, o.now);
        apply(tx, 'delete', ticket_id, o);
        deleted_ticket_ids.push(ticket_id);
      }
      // A Ticket that arrived after the agreement was not agreed to. It moves to The Boss.
      const moved_ticket_ids =
        tickets === null
          ? []
          : hand_over_manager_work(tx, id, {
              ...o,
              to: tickets.kind === 'move' ? tickets.to : CHIEF_HOLDER,
            });
      return_outside_reviews(tx, id, o);
      const deleted = delete_manager_rows(tx, id, o.now);
      quarantined = quarantine_manager_files(db_path, id);
      return { value: { ...deleted, moved_ticket_ids, deleted_ticket_ids }, conversation_ids };
    }
    try {
      return await with_agents_stopped(
        system,
        { agents, origin: { reason: 'manager_deleted', principal }, for_good: true },
        () => {
          const outcome = database.write(remove);
          saved = true;
          return outcome;
        },
      );
    } finally {
      // The save decides, also when a later step fails.
      if (saved) {
        purge_quarantined_files(quarantined);
        remove_moving_home(db_path, id);
      } else restore_quarantined_files(quarantined);
    }
  });
}
