/**
 * The core's receiver for a command run's result, keyed by its attempt. A pass files the output as
 * the stage's proposal through the same writer and checks as a Worker's proposal, so the ceiling
 * decides what happens next. A check that refuses the output turns the run into a fail. After a fail,
 * the Ticket gets the stages that its stage sets. Without them, or after the last repair, the
 * attempt errors, with the end of the command's log or its run record in the reason, and wakes
 * nobody but the supervisor. A result for an attempt that moved on, such as a run that a send back
 * stopped, changes nothing.
 */
import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { CommandRunEnded } from '../../command_runs/contracts.ts';
import { MAX_REPAIRS } from '../../worker_types/contracts.ts';
import {
  failed_stage_text,
  judge_command_run,
  reason_text,
  run_record_links,
} from '../logic/rules/command_results.ts';
import { stage_definition } from '../logic/rules/stages.ts';
import { continue_after_fail, file_current_proposal, read_ticket } from './index.ts';
import * as step_attempts from './step_attempts.ts';

export type CommandRunFacts = Pick<
  CommandRunEnded,
  | 'ticket_id'
  | 'ending'
  | 'exit_status'
  | 'output'
  | 'output_too_large'
  | 'log_tail'
  | 'detail'
  | 'run_record'
  | 'checkout_changed'
>;

export function receive_command_result(
  tx: TransactionSql,
  attempt_id: number,
  result: CommandRunFacts,
  now: number,
): void {
  if (!step_attempts.is_running_command_attempt(tx, attempt_id)) return;
  const ticket = read_ticket(tx, result.ticket_id);
  const { command, structure, after_fail } = stage_definition(ticket.workflow, ticket.stage);
  const links = run_record_links(ticket.id, result.run_record);
  // The stop came from the archive. A command that must not act twice waits for a person.
  if (
    result.ending === 'stopped' &&
    ticket.manager_archived_at !== null &&
    command!.safe_to_rerun
  ) {
    const reason = 'its Manager was archived, and the Worker with it';
    step_attempts.command_interrupted(tx, attempt_id, reason, now, { in_a_row: false });
    return;
  }
  let judged = judge_command_run(result, command!, links);
  if (judged.kind === 'passed' && structure && result.output_too_large)
    judged = {
      kind: 'failed',
      reason: 'the output is too large, so parts of it are missing',
      ends: { file: 'Output', link: links.output },
    };
  if (judged.kind === 'passed') {
    const body = judged.body;
    try {
      // The checks refuse before anything is written. The savepoint keeps that true.
      tx.savepoint((inner) => {
        step_attempts.command_received_send_back(inner, attempt_id);
        file_current_proposal(inner, ticket.id, {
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
      return;
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      judged = {
        kind: 'failed',
        reason: `the proposal check refused the output: ${error.message}`,
      };
    }
  }
  if (judged.kind === 'failed' && after_fail) {
    if (continue_after_fail(tx, ticket.id, { body: failed_stage_text(judged, links), now })) return;
    judged = { ...judged, reason: `${judged.reason}, after ${MAX_REPAIRS} repairs` };
  }
  const reason = reason_text(judged, links);
  // The step is due again, as when an opener was never handed over.
  if (judged.kind === 'not_started') step_attempts.opener_not_sent(tx, attempt_id, now);
  else if (judged.kind === 'interrupted')
    step_attempts.command_interrupted(tx, attempt_id, reason, now);
  else step_attempts.command_failed(tx, attempt_id, reason, now);
}
