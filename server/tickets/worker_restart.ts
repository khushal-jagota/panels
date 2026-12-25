import {
  end_messages_without_conversation,
  keep_waiting_messages,
} from '../message_delivery/data/messages.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { apply } from './core/apply.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
/**
 * Kill a Ticket's conversation and prove that it stopped, then report the restart through
 * `apply(worker_restarted)`. The core closes the old attempt whatever its state and queues a
 * fresh one. Only the mover starts it (incident #37).
 */
import { PlannerError, type Principal } from '../core/contracts.ts';
import { owned } from '../core/authority/logic.ts';
import { requireAbove } from '../core/authority/service.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import { awake } from '../cloud/bound.ts';
import { is_unborn_cloud_computer } from '../cloud/data.ts';
import { read_machine } from '../machines/data.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import * as worker_step_readiness from '../runtime/worker_step_readiness.ts';
import * as tickets_data from './data/index.ts';
import * as step_attempts from './data/step_attempts.ts';
import * as locale_configuration from './locale_configuration.ts';
import { stage_ownership_mode } from './logic/rules/stages.ts';
import type { Ticket } from './contracts.ts';
import {
  read_worker_setup,
  still_setting_up,
  WORKER_SETUP_RESTART_REFUSAL_SECONDS,
} from '../ticket_workspaces/worker_setup.ts';
export function require_restartable(
  sql: ReadSql,
  principal: Principal,
  ticket_id: string,
  rerun_command = false,
): Ticket {
  const target = { kind: 'ticket' as const, id: ticket_id };
  requireAbove(sql, principal, rerun_command ? owned(target) : target);
  const ticket = tickets_data.read_ticket(sql, ticket_id);
  // A setup that has outlived the bound may be stuck, so restart stays available as the way out.
  const setup = read_worker_setup(sql, ticket_id);
  if (setup !== null && now_ms() / 1000 - setup.began_at < WORKER_SETUP_RESTART_REFUSAL_SECONDS)
    throw new PlannerError('validation', still_setting_up(setup), {
      ticket_id,
      worker_setup: setup,
    });
  const ownership = stage_ownership_mode(ticket.stage, { worker_type_definition: ticket.workflow });
  if (rerun_command && ownership !== 'command')
    throw new PlannerError('validation', 'This Stage has no command to rerun', {
      ticket_id,
      stage: ticket.stage,
    });
  if (
    ownership !== 'worker' &&
    ownership !== 'command' &&
    !step_attempts.has_undelivered_notes(sql, ticket_id) &&
    step_attempts.current_decision(sql, ticket)?.delivery !== 'unknown'
  ) {
    throw new PlannerError(
      'validation',
      'Only a Stage with Worker owned or a command has a step to restart',
      {
        ticket_id,
        stage: ticket.stage,
      },
    );
  }
  return ticket;
}
/** On a cloud computer that never started, no Worker needs a stop, and the new step waits for it. */
function require_present_machine(sql: ReadSql, ticket: Ticket): void {
  if (is_unborn_cloud_computer(sql, ticket.machine_id)) return;
  if (!locale_configuration.machine_is_present(sql, now_ms(), ticket.machine_id)) {
    const ownership = stage_ownership_mode(ticket.stage, {
      worker_type_definition: ticket.workflow,
    });
    const destination = read_machine(sql, ticket.machine_id);
    throw new PlannerError(
      'validation',
      ownership === 'command'
        ? `Waiting for ${destination.name}: rerun the command once it is back`
        : `Waiting for ${destination.name}: restart this Worker once it is back`,
      {
        ticket_id: ticket.id,
      },
    );
  }
}
interface RestartOptions {
  now: () => number;
  /** Only rerun the command of a command stage. The Ticket's own Worker can ask for this. */
  rerun_command?: boolean;
  write_employee_configuration?: ((sql: TransactionSql, now: number) => void) | null;
}
export async function restart_worker(
  conversations: ConversationSystem,
  database: Database,
  principal: Principal,
  ticket_id: string,
  options: RestartOptions,
): Promise<Record<string, unknown>> {
  let killed_conversation_id: string | null = null;
  let killed_conversation_looked_running = false;
  let revision_restarted_in_fresh_conversation = false;
  let step_queued = false;
  let reruns_command = false;
  // Refuse before the lock: a Home setup holds that lock until its Worker runs.
  const sleeping = database.read((sql) => {
    const { machine_id } = require_restartable(sql, principal, ticket_id, options.rerun_command);
    return is_unborn_cloud_computer(sql, machine_id) ? null : machine_id;
  });
  if (sleeping !== null) await awake(database, sleeping);
  database.read((sql) => require_present_machine(sql, tickets_data.read_ticket(sql, ticket_id)));
  await conversation_start.run_recipient_lifecycle(`ticket:${ticket_id}`, async () => {
    const ticket = database.read((sql) => {
      const current = require_restartable(sql, principal, ticket_id, options.rerun_command);
      require_present_machine(sql, current);
      const refusal = conversation_start.configured_ticket_execution_refusal(
        database,
        sql,
        current,
      );
      if (refusal !== null) throw refusal;
      return current;
    });
    const target = { kind: 'ticket' as const, id: ticket_id };
    // On a command stage this is a rerun of the command. The Worker's conversation stays, and the
    // mover stops a run that is still going before the next one starts.
    if (
      stage_ownership_mode(ticket.stage, { worker_type_definition: ticket.workflow }) === 'command'
    ) {
      reruns_command = true;
      step_queued = database.write((tx) => {
        // As for a Worker's restart, a rerun takes the Ticket back from a move that failed.
        const generation = begin_recipient_lifecycle(tx, target);
        if (ticket.conversation_id !== null)
          keep_waiting_messages(tx, ticket.conversation_id, target);
        finish_recipient_lifecycle(tx, target, generation);
        // A new model or backend is for the later agent stages. The write refuses one while the
        // Worker's conversation holds the old one, and then nothing reruns.
        options.write_employee_configuration?.(tx, options.now());
        apply(tx, 'worker_restarted', ticket_id, {
          killed_conversation_id: null,
          rerun_by_worker: principal.kind === 'ticket',
          now: options.now(),
        });
        return step_attempts.read_open_attempt(tx, ticket_id)?.state === 'queued';
      });
      // The messages that a failed move left there go out now.
      if (ticket.conversation_id !== null)
        conversations.end_move(ticket.conversation_id, { moved: false });
      return;
    }
    const generation = database.write((tx) => begin_recipient_lifecycle(tx, target));
    release_admission_leases();
    killed_conversation_id = ticket.conversation_id;
    const finish: Parameters<ConversationSystem['kill_for_restart']>[2] = async (check_cleanup) => {
      let cleanup_checked = check_cleanup === null;
      try {
        database.write((sql) => {
          check_cleanup?.(sql);
          cleanup_checked = true;
          finish_recipient_lifecycle(sql, target, generation);
          _unlink_give_back_the_claim_and_write_configuration(sql, ticket_id, {
            killed_conversation_id,
            write_employee_configuration: options.write_employee_configuration,
            now: options.now(),
          });
          // Read in the restart's own write: the mover may take the step as soon as it commits.
          step_queued = step_attempts.read_open_attempt(sql, ticket_id)?.state === 'queued';
        });
      } catch (error) {
        if (killed_conversation_id !== null && cleanup_checked) {
          try {
            database.write((sql) => {
              check_cleanup?.(sql);
              finish_recipient_lifecycle(sql, target, generation);
              _unlink_give_back_the_claim_and_write_configuration(sql, ticket_id, {
                killed_conversation_id,
                now: options.now(),
                recover_after_failure: false,
              });
            });
          } catch (cleanup) {
            console.error(
              'Could not release retired Worker ownership after restart failure',
              cleanup,
            );
          }
        }
        throw error;
      }
    };
    try {
      if (killed_conversation_id !== null) {
        revision_restarted_in_fresh_conversation = database.read(
          (sql) =>
            step_attempts.has_undelivered_notes(sql, ticket_id) ||
            (ticket.pending_proposal === null &&
              step_attempts.current_decision(sql, ticket)?.delivery === 'unknown'),
        );
        killed_conversation_looked_running = await conversations.is_running(killed_conversation_id);
        await conversations.kill_for_restart(killed_conversation_id, ticket_id, finish, {
          reason: 'worker_restart',
          principal,
        });
      } else {
        await finish(null);
      }
    } catch (error) {
      // A delete does not wait for a restart. Then the Ticket is gone, and there is nothing to write.
      database.read((sql) => tickets_data.read_deletion_subject(sql, ticket_id));
      // A failed restart must not close message admission indefinitely, so keep the old source
      // and an errored claim.
      database.write((sql) => {
        finish_recipient_lifecycle(sql, target, generation);
        // The kill may have moved the attempt already: a stop leaves it waiting, and a lost
        // process queues a resume. The failure errors whichever attempt is open now.
        apply(
          sql,
          'step_failed',
          ticket_id,
          step_attempts.expected_open_attempt(sql, ticket_id),
          `Restart failed. Retry restart: ${error instanceof Error ? error.message : String(error)}`,
          options.now(),
        );
      });
      throw error;
    }
  });
  return database.read((sql) => ({
    ..._restart_result(
      sql,
      ticket_id,
      killed_conversation_id,
      killed_conversation_looked_running,
      revision_restarted_in_fresh_conversation,
      step_queued,
    ),
    ...(reruns_command ? { reruns_command } : {}),
  }));
}
export function _unlink_give_back_the_claim_and_write_configuration(
  sql: TransactionSql,
  ticket_id: string,
  options: {
    killed_conversation_id: string | null;
    write_employee_configuration?: ((sql: TransactionSql, now: number) => void) | null;
    now: number;
    recover_after_failure?: boolean;
  },
): void {
  end_messages_without_conversation(sql, { kind: 'ticket', id: ticket_id }, 'discarded');
  const ticket = tickets_data.read_ticket(sql, ticket_id);
  if (
    options.recover_after_failure === false &&
    ticket.conversation_id !== options.killed_conversation_id
  )
    return;
  if (options.recover_after_failure === false) {
    apply(
      sql,
      'step_failed',
      ticket_id,
      step_attempts.expected_open_attempt(sql, ticket_id),
      'Restart failed after the old Worker stopped. Retry restart before this Ticket can start again.',
      options.now,
    );
    if (options.killed_conversation_id !== null)
      apply(sql, 'conversation_link_cleared', ticket_id, {
        expected_conversation_id: options.killed_conversation_id,
        now: options.now,
      });
  } else
    apply(sql, 'worker_restarted', ticket_id, {
      killed_conversation_id: options.killed_conversation_id,
      now: options.now,
    });
  options.write_employee_configuration?.(sql, options.now);
}
export function _restart_result(
  sql: ReadSql,
  ticket_id: string,
  killed_conversation_id: string | null,
  killed_conversation_looked_running: boolean,
  revision_restarted_in_fresh_conversation: boolean,
  step_queued: boolean,
): Record<string, unknown> {
  const restarted = tickets_data.read_ticket(sql, ticket_id);
  const state = restarted.step_attempt?.state;
  const step_waits_for =
    state === 'queued'
      ? worker_step_readiness.worker_step_blocker(sql, restarted, {
          worker_type_definition: restarted.workflow,
        })
      : null;
  return {
    ticket_id,
    killed_conversation_id,
    killed_conversation_looked_running,
    revision_restarted_in_fresh_conversation,
    employee_configuration: {
      employee_backend: restarted.employee_backend,
      employee_launch_model: restarted.employee_launch_model,
      employee_launch_reasoning_effort: restarted.employee_launch_reasoning_effort,
      employee_account_id: restarted.employee_account_id,
    },
    ticket_status: restarted.ticket_status,
    conversation_id: restarted.conversation_id,
    step_queued,
    step_waits_for,
  };
}
