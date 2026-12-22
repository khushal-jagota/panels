import { current_attention } from '../../conversation/publication/attention.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { read_worker_setup } from '../../ticket_workspaces/worker_setup.ts';
import type { Ticket } from '../contracts.ts';
import { decide_ticket_presentation } from '../logic/status_presentation.ts';

/**
 * What the Worker is doing, which no revision of the Ticket covers. It holds only what the state
 * of the Ticket needs, so a step or a message of a running Worker does not move the version.
 */
export function worker_facts(sql: ReadSql, ticket_id: string, conversation_id: string | null) {
  const attention =
    conversation_id === null
      ? undefined
      : current_attention(sql, [conversation_id]).get(conversation_id);
  return {
    attention: attention
      ? {
          signal: {
            working: attention.signal.working,
            message_for_owner: attention.signal.message_for_owner,
          },
          awaiting_answer: attention.awaiting_answer,
          last_turn_failed: attention.last_turn_failed,
        }
      : null,
    worker_setup: read_worker_setup(sql, ticket_id),
  };
}

/** The state that the sidebar row of this Ticket has, decided by the same rule. */
export function ticket_state(sql: ReadSql, ticket: Ticket, blocked: boolean) {
  const { attention, worker_setup } = worker_facts(sql, ticket.id, ticket.conversation_id);
  const stage = ticket.workflow.stages.find((s) => s.id === ticket.stage);
  const manager =
    ticket.manager_id === null
      ? undefined
      : sql.get<{ settled: number }>('SELECT settled FROM managers WHERE id=?', [
          ticket.manager_id,
        ]);
  const { need: _need, ...state } = decide_ticket_presentation(
    {
      stage: ticket.stage,
      terminal: stage?.is_terminal,
      stage_ownership: stage?.ownership_mode,
      gating_field: stage?.gating_field,
      ticket_status: ticket.ticket_status,
      is_backlogged: ticket.is_backlogged,
      ceiling_holder: ticket.ceiling_holder,
      proposal_field: ticket.pending_proposal?.field,
      blocked,
      worker_setup,
    },
    attention,
    Boolean(manager?.settled),
  );
  return { ...state, worker_setup };
}
