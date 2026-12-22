/**
 * The core's receiver for a command run's result, keyed by its attempt. A pass files the output as
 * the stage's proposal through the same writer and checks as a Worker's proposal, so the ceiling
 * decides what happens next. A check that refuses the output turns the run into a fail. A fail
 * errors the attempt, with the run record named in its reason, and wakes nobody but the
 * supervisor. A result for an attempt that moved on, such as a run that a send back stopped,
 * changes nothing. It returns the Ticket when it filed the proposal.
 */
import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { CommandRunEnded } from '../../command_runs/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { judge_command_run, run_record_link } from '../logic/rules/command_results.ts';
import { stage_definition } from '../logic/rules/stages.ts';
import { file_current_proposal, read_ticket } from './index.ts';
import * as step_attempts from './step_attempts.ts';

export type CommandRunFacts = Pick<
  CommandRunEnded,
  | 'ticket_id'
  | 'ending'
  | 'exit_status'
  | 'output'
  | 'output_too_large'
  | 'detail'
  | 'run_record'
  | 'checkout_changed'
>;

export function receive_command_result(
  tx: TransactionSql,
  attempt_id: number,
  result: CommandRunFacts,
  now: number,
): Ticket | null {
  if (!step_attempts.is_running_command_attempt(tx, attempt_id)) return null;
  const ticket = read_ticket(tx, result.ticket_id);
  const command = stage_definition(ticket.workflow, ticket.stage).command!;
  const record = run_record_link(ticket.id, result.run_record);
  let judged = judge_command_run(result, command, {
    record,
    output: run_record_link(ticket.id, result.run_record, 'output.md'),
  });
  if (judged.kind === 'passed') {
    const body = judged.body;
    try {
      // The checks refuse before anything is written. The savepoint keeps that true.
      return tx.savepoint((inner) => {
        step_attempts.command_received_send_back(inner, attempt_id);
        return file_current_proposal(inner, ticket.id, {
          body,
          principal: { kind: 'ticket', id: ticket.id },
          now,
          expected_stage: ticket.stage,
          command_run: {
            attempt_id,
            run_record: result.run_record,
            checkout_changed: result.checkout_changed,
          },
        });
      });
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      judged = {
        kind: 'failed',
        reason: `the proposal check refused the output: ${error.message}`,
      };
    }
  }
  // Machine code's detail can end in its own period.
  const reason = `${judged.reason.replace(/\.+$/, '')}. Run record: ${record}`;
  // The step is due again, as when an opener was never handed over.
  if (judged.kind === 'not_started') step_attempts.opener_not_sent(tx, attempt_id, now);
  else if (judged.kind === 'interrupted')
    step_attempts.command_interrupted(tx, attempt_id, reason, now);
  else step_attempts.command_failed(tx, attempt_id, reason, now);
  return null;
}
