import { createHash } from 'node:crypto';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { require_sources_handed_off } from '../measure_sources/responsibility.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { with_agents_stopped } from '../runtime/forced_stop.ts';
import { busy_workspace_tickets } from '../ticket_workspaces/data.ts';
import type { TicketDeletion, TicketDeletionPreview } from './contracts.ts';
import { apply } from './core/apply.ts';
import { read_deletion_subject } from './data/index.ts';
import { deletion_blocks } from './data/blocks.ts';

function inspect(
  sql: ReadSql,
  id: string,
  principal: Principal,
  expected: string | null,
  /** Set when a different Worker since the question must not hold the delete back. */
  asked_about?: { conversation_id: string | null },
) {
  requireAbove(sql, principal, { kind: 'ticket', id });
  const ticket = read_deletion_subject(sql, id);
  require_sources_handed_off(sql, id);
  const blocks = deletion_blocks(sql, id);
  // A recap or a turn ending does not change the question. A different Worker or
  // a different set of affected Tickets does.
  const confirmation = createHash('sha256')
    .update(
      JSON.stringify([
        id,
        ticket.title,
        ticket.manager_id,
        ticket.machine_id,
        (asked_about ?? ticket).conversation_id,
        blocks,
      ]),
    )
    .digest('hex');
  if (expected !== null && confirmation !== expected)
    throw new PlannerError('revision_conflict', 'The Ticket changed. Check the deletion again.');
  return { ticket, blocks, confirmation };
}

type Target = {
  database: Database;
  conversations: ConversationSystem | undefined;
  principal: Principal;
  id: string;
};

async function turn_running(target: Target, conversation_id: string | null): Promise<boolean> {
  if (conversation_id !== null) {
    if (!target.conversations)
      throw new PlannerError('retry_later', 'Worker status is unavailable.');
    return target.conversations.is_running(conversation_id);
  }
  return false;
}

/**
 * One delete, or question about a delete, of this Ticket at a time. A restart or a move of its
 * Worker can wait for a machine that is away, so a delete does not wait for their lock. They find
 * no Ticket when they go on.
 */
function run_deletion<T>(id: string, operation: () => Promise<T>): Promise<T> {
  return conversation_link_lock(`deletion:ticket:${id}`).run_lifecycle(operation);
}

export function preview_deletion(target: Target): Promise<TicketDeletionPreview> {
  const { database, principal, id } = target;
  // A status read after a lost response must wait for an admitted delete to finish.
  return run_deletion(id, async () => {
    const { ticket, blocks, confirmation } = database.read((sql) =>
      inspect(sql, id, principal, null),
    );
    return {
      title: ticket.title,
      manager_id: ticket.manager_id,
      blocks,
      confirmation,
      stop_required:
        (await turn_running(target, ticket.conversation_id)) ||
        database.read((sql) => busy_workspace_tickets(sql).has(id)),
    };
  });
}

/** Without `force`, a Ticket whose Worker runs stays. */
export function delete_ticket(
  target: Target,
  force: boolean,
  expected: string | null,
  now: () => number,
): Promise<TicketDeletion> {
  const { database, principal, id, conversations } = target;
  return run_deletion(id, async () => {
    const { ticket, confirmation } = database.read((sql) => inspect(sql, id, principal, expected));
    const { conversation_id } = ticket;
    const running = () =>
      new PlannerError('already_running', 'Ticket activity is still running', { ticket_id: id });
    if (!force && (await turn_running(target, conversation_id))) throw running();
    // The stop ends this work too, so the check in the write comes too late to spare it.
    if (!force && database.read((sql) => busy_workspace_tickets(sql).has(id))) throw running();
    if (!conversations) throw new PlannerError('retry_later', 'Worker status is unavailable.');
    return with_agents_stopped(
      conversations,
      {
        agents: [{ kind: 'ticket', id, conversation_id }],
        origin: { reason: 'ticket_deleted', principal },
        for_good: true,
      },
      () =>
        database.write((tx) => {
          // A restart that ends during a forced stop changes the conversation. The delete goes on.
          const asked_about = force ? { conversation_id } : undefined;
          const current = inspect(tx, id, principal, confirmation, asked_about).ticket;
          if (!force && busy_workspace_tickets(tx).has(id)) throw running();
          return {
            value: apply(tx, 'delete', id, { principal, now: now(), even_while_running: force }),
            conversation_ids: [current.conversation_id],
          };
        }),
    );
  });
}
