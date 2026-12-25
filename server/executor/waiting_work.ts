/** What waits for one machine. A machine that sleeps on purpose wakes for it. */
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import { conversations_with_messages_to_deliver } from '../message_delivery/data/messages.ts';
import { open_step_tickets } from '../needs/data.ts';
import { worker_step_is_due } from '../runtime/worker_step_readiness.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { now_ms } from './clock.ts';
import { tracked_waits } from './data/mailbox.ts';
import { read_presence } from './home_presence_store.ts';
import { ReplacementStallSource } from './home_runs.ts';

function step_is_due(sql: ReadSql, ticket_id: string, machine_id: string): boolean {
  try {
    const ticket = read_ticket(sql, ticket_id);
    return (
      ticket.machine_id === machine_id &&
      worker_step_is_due(sql, ticket, { worker_type_definition: ticket.workflow })
    );
  } catch (error) {
    if (error instanceof PlannerError && error.code === 'not_found') return false;
    throw error;
  }
}
export function waiting_work(sql: ReadSql, machine_id: string): boolean {
  const now = now_ms();
  const lease = read_presence(sql, machine_id)?.lease;
  return (
    (lease != null &&
      (lease.waiting_conversations.length > 0 || lease.waiting_conversations_truncated)) ||
    // A queued command, a stop without proof, and an old process whose output still drains.
    tracked_waits(sql, now, machine_id).length > 0 ||
    new ReplacementStallSource(machine_id).tracked_waits(sql, now).length > 0 ||
    open_step_tickets(sql, Math.floor(now / 1000)).some((id) => step_is_due(sql, id, machine_id)) ||
    conversations_with_messages_to_deliver(sql).some(
      (id) => conversation_machine_id(sql, id) === machine_id,
    ) ||
    // The first message of a Ticket can come before its conversation.
    sql.get(
      "SELECT 1 FROM messages m JOIN tickets t ON m.recipient_kind='ticket' AND t.id=m.recipient_id WHERE t.machine_id=? AND m.state='waiting' AND m.conversation_id IS NULL",
      [machine_id],
    ) !== undefined
  );
}
