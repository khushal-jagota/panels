import { createHash } from 'node:crypto';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import {
  hand_over_sources,
  require_sources_handed_off,
} from '../measure_sources/responsibility.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { run_recipient_lifecycle } from '../runtime/conversation_start.ts';
import { busy_workspace_tickets } from '../ticket_workspaces/data.ts';
import type { TicketDeletion, TicketDeletionPreview } from './contracts.ts';
import { apply } from './core/apply.ts';
import { load_ticket_for_write } from './data/index.ts';
import { deletion_blocks } from './data/blocks.ts';

function inspect(
  sql: ReadSql,
  id: string,
  principal: Principal,
  expected: string | null,
  sources_go_along = false,
) {
  requireAbove(sql, principal, { kind: 'ticket', id });
  const ticket = load_ticket_for_write(sql, id);
  if (!sources_go_along) require_sources_handed_off(sql, id);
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
        ticket.conversation_id,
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
  /** Who takes its measure sources, in the write that deletes it. Without it, they must be gone. */
  sources_to?: Principal;
};

async function turn_running(target: Target, conversation_id: string | null): Promise<boolean> {
  if (conversation_id !== null) {
    if (!target.conversations)
      throw new PlannerError('retry_later', 'Worker status is unavailable.');
    return target.conversations.is_running(conversation_id);
  }
  return false;
}

export function preview_deletion(target: Target): Promise<TicketDeletionPreview> {
  const { database, principal, id } = target;
  // A status read after a lost response must wait for an admitted delete to finish.
  return run_recipient_lifecycle(`ticket:${id}`, async () => {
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

export function delete_ticket(
  target: Target,
  force: boolean,
  expected: string | null,
  now: () => number,
): Promise<TicketDeletion> {
  const { database, principal, id, conversations, sources_to } = target;
  const recipient = { kind: 'ticket' as const, id };
  return run_recipient_lifecycle(`ticket:${id}`, async () => {
    const { ticket, confirmation } = database.read((sql) =>
      inspect(sql, id, principal, expected, sources_to !== undefined),
    );
    const conversation = ticket.conversation_id;
    const running = () =>
      new PlannerError('already_running', 'Ticket activity is still running', { ticket_id: id });
    if (!force && (await turn_running(target, conversation))) throw running();

    function remove(tx: TransactionSql) {
      if (sources_to) hand_over_sources(tx, { kind: 'ticket', id }, sources_to, now());
      inspect(tx, id, principal, confirmation);
      // A stopped step can still own its attempt. Setup, open turns and tasks
      // must all be gone, even after an explicit stop.
      if (
        busy_workspace_tickets(tx, { include_attempts: !force || conversation === null }).has(id)
      ) {
        if (!force) throw running();
        throw new PlannerError(
          'retry_later',
          'Regular Staff cannot confirm that the Worker stopped.',
        );
      }
      return apply(tx, 'delete', id, { principal, now: now(), even_while_running: force });
    }
    if (!force || conversation === null) return database.write(remove);
    if (!conversations) throw new PlannerError('retry_later', 'Worker status is unavailable.');

    const generation = database.write((tx) => begin_recipient_lifecycle(tx, recipient));
    release_admission_leases();
    let deleted: TicketDeletion | undefined;
    let stopped = false;
    try {
      // Use the same custody proof as restart. Commit under the conversation
      // lock so a new turn cannot slip between the proof and the deletion.
      await conversations.kill_for_restart(
        conversation,
        id,
        async (check_cleanup) => {
          deleted = database.write((tx) => {
            check_cleanup?.(tx);
            stopped = true;
            finish_recipient_lifecycle(tx, recipient, generation);
            return remove(tx);
          });
        },
        { reason: 'ticket_deleted', principal },
      );
      if (!deleted) throw new PlannerError('retry_later', 'Worker stop unconfirmed.');
      return deleted;
    } catch (error) {
      if (deleted) return deleted;
      database.write((tx) => finish_recipient_lifecycle(tx, recipient, generation));
      throw new PlannerError(
        'retry_later',
        stopped
          ? 'The Worker stopped, but Regular Staff could not delete the Ticket. Check the Ticket before you try again.'
          : 'Regular Staff cannot confirm that the Worker stopped. Check the Worker before you try again.',
        { ticket_id: id, worker_stopped: stopped },
        { cause: error },
      );
    }
  });
}
