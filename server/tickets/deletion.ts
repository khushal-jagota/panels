import { require_no_open_sending } from '../draft_proposals/filing.ts';
import { ticket_manager_fields } from '../managers/supervisors.ts';
import { createHash } from 'node:crypto';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { cloud_kept_work, delete_cloud_computer } from '../cloud/bound.ts';
import type { KeptCloudWork } from '../shared/cloud.ts';
import { require_sources_handed_off } from '../measure_sources/responsibility.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { with_agents_stopped } from '../runtime/forced_stop.ts';
import { busy_workspace_tickets } from '../ticket_workspaces/data.ts';
import type { TicketDeletion, TicketDeletionPreview } from './contracts.ts';
import { apply } from './core/apply.ts';
import { read_deletion_subject } from './data/index.ts';
import { deletion_blocks } from './data/blocks.ts';
import { review_agents } from '../agent_identity/review_agents.ts';

function inspect(
  sql: ReadSql,
  id: string,
  principal: Principal,
  expected: string | null,
  cloud: KeptCloudWork | null,
  /** Set when a different Worker since the question must not hold the delete back. */
  asked_about?: { conversation_id: string | null },
) {
  requireAbove(sql, principal, { kind: 'ticket', id });
  const ticket = read_deletion_subject(sql, id);
  require_sources_handed_off(sql, id);
  require_no_open_sending(sql, id);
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
        ...(cloud === null ? [] : [cloud]),
      ]),
    )
    .digest('hex');
  if (expected !== null && confirmation !== expected)
    throw new PlannerError(
      'revision_conflict',
      'The Worker or its work changed. Check the deletion again.',
    );
  return { ticket, blocks, confirmation };
}

type Target = {
  database: Database;
  conversations: ConversationSystem | undefined;
  principal: Principal;
  id: string;
};

/** It can wake the computer, so a caller who may not delete the Ticket must stop before it. */
async function cloud_work({ database, principal, id }: Target): Promise<KeptCloudWork | null> {
  const { machine_id } = database.read((sql) => inspect(sql, id, principal, null, null).ticket);
  return cloud_kept_work(database, machine_id);
}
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
    const cloud = await cloud_work(target);
    const { ticket, blocks, confirmation } = database.read((sql) =>
      inspect(sql, id, principal, null, cloud),
    );
    return {
      cloud,
      title: ticket.title,
      manager_id: ticket_manager_fields(ticket.manager_id).manager_id,
      blocks,
      confirmation,
      stop_required:
        (await turn_running(target, ticket.conversation_id)) ||
        database.read((sql) => busy_workspace_tickets(sql).has(id)),
    };
  });
}

/** A delete goes ahead whatever the Worker is doing. The mover stops a command that still runs. */
export function delete_ticket(
  target: Target,
  expected: string | null,
  now: () => number,
): Promise<TicketDeletion> {
  const { database, principal, id, conversations } = target;
  return run_deletion(id, async () => {
    // Without the answer of a person, the computer stays while only it has some work.
    const cloud = expected === null ? null : await cloud_work(target);
    const { ticket, confirmation } = database.read((sql) =>
      inspect(sql, id, principal, expected, cloud),
    );
    const { conversation_id, machine_id } = ticket;
    if (!conversations) throw new PlannerError('retry_later', 'Worker status is unavailable.');
    const deleted = await with_agents_stopped(
      conversations,
      {
        agents: [
          { kind: 'ticket', id, conversation_id },
          ...database.read((sql) => review_agents(sql, id)),
        ],
        origin: { reason: 'ticket_deleted', principal },
        for_good: true,
      },
      () =>
        database.write((tx) => {
          // A restart that ends during the stop changes the conversation. The delete goes on.
          const current = inspect(tx, id, principal, confirmation, cloud, {
            conversation_id,
          }).ticket;
          const conversation_ids = [
            current.conversation_id,
            ...review_agents(tx, id).map((agent) => agent.conversation_id),
          ];
          return { value: apply(tx, 'delete', id, { principal, now: now() }), conversation_ids };
        }),
    );
    if (cloud !== null && principal.kind === 'owner')
      await delete_cloud_computer(database, machine_id);
    return deleted;
  });
}
