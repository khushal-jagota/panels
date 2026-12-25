/** What waits for one machine. A machine that sleeps on purpose wakes for it. */
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { agent_machine_id, conversation_machine_id } from '../machines/conversation_machine.ts';
import { conversations_with_messages_to_deliver } from '../message_delivery/data/messages.ts';
import type { NoticeRecipient } from '../needs/contracts.ts';
import { open_step_tickets, recipients_with_due_notices } from '../needs/data.ts';
import { worker_step_is_due } from '../runtime/worker_step_readiness.ts';
import { reviewedStage } from '../shared/agentReviewer.ts';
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
/** An agent that reviews a Ticket runs on the machine of the Ticket. */
function machine_of(sql: ReadSql, { kind, id }: NoticeRecipient): string | undefined {
  if (kind === 'chief') return agent_machine_id(sql, { kind });
  if (kind === 'manager') return agent_machine_id(sql, { kind, id });
  const ticket_id = kind === 'ticket' ? id : reviewedStage(id).ticket_id;
  return sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [ticket_id])
    ?.machine_id;
}
/** The process of the agent holds its timer, so a machine that sleeps cannot let it fire. */
export function timer_can_fire(sql: ReadSql, machine_id: string): boolean {
  return (
    sql.get('SELECT 1 FROM conversation_native_timer_slots WHERE machine_id=? LIMIT 1', [
      machine_id,
    ]) !== undefined
  );
}
export function waiting_work(sql: ReadSql, machine_id: string): boolean {
  const now = now_ms();
  const lease = read_presence(sql, machine_id)?.lease;
  return (
    (lease != null &&
      (lease.waiting_conversations.length > 0 || lease.waiting_conversations_truncated)) ||
    // Also a command that the machine took and did not finish, such as the start of an agent.
    sql.get(
      "SELECT 1 FROM executor_commands WHERE machine_id=? AND state IN ('waiting','delivered') LIMIT 1",
      [machine_id],
    ) !== undefined ||
    // A stop without proof, and an old process whose output still drains.
    tracked_waits(sql, now, machine_id).length > 0 ||
    new ReplacementStallSource(machine_id).tracked_waits(sql, now).length > 0 ||
    open_step_tickets(sql, Math.floor(now / 1000)).some((id) => step_is_due(sql, id, machine_id)) ||
    conversations_with_messages_to_deliver(sql).some(
      (id) => conversation_machine_id(sql, id) === machine_id,
    ) ||
    [
      ...recipients_with_due_notices(sql, Math.floor(now / 1000)),
      // The first message can come before its conversation.
      ...sql.all<NoticeRecipient>(
        "SELECT DISTINCT recipient_kind AS kind,recipient_id AS id FROM messages WHERE state='waiting' AND conversation_id IS NULL AND recipient_kind IN ('ticket','manager')",
      ),
    ].some((recipient) => machine_of(sql, recipient) === machine_id)
  );
}
