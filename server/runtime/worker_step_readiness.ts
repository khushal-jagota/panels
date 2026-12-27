/** The read-only readiness decision. Preserve first-refusal order. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Ticket } from '../tickets/contracts.ts';
import type { WorkflowDefinition } from '../worker_types/contracts.ts';
import {
  stage_definition,
  gating_field,
  stage_ownership_mode,
} from '../tickets/logic/rules/stages.ts';
import { known_conversation_backend_key } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import * as locale_configuration from '../tickets/locale_configuration.ts';
import { copies_due } from '../tickets/data/sent_back_files.ts';
import { github_blocker } from '../github/data.ts';
import { command_run_is_live } from '../command_runs/home.ts';
import { stage_commands, state_of, ticket_owners } from '../command_approvals/data.ts';
interface ReadinessOptions {
  worker_type_definition: WorkflowDefinition;
}
export function worker_step_blocker(
  sql: ReadSql,
  ticket: Ticket,
  options: ReadinessOptions,
): string | null {
  if (ticket.manager_archived_at !== null) return 'the Manager of the Ticket is archived';
  if (ticket.is_backlogged) return 'the Ticket is backlogged';
  if (!locale_configuration.can_execute_machine(ticket.machine_id, sql)) {
    return locale_configuration.machine_unavailable_reason(ticket.machine_id, sql);
  }
  if (!locale_configuration.machine_is_present(sql, now_ms(), ticket.machine_id)) {
    return locale_configuration.machine_unavailable_reason(ticket.machine_id, sql);
  }
  const blocker = due_step_blocker(sql, ticket, options);
  if (blocker !== null) return blocker;
  return stage_ownership_mode(ticket.stage, options) === 'command'
    ? locale_configuration.command_run_blocker(sql, ticket.machine_id)
    : null;
}
/**
 * A machine that sleeps on purpose wakes for a step that is due, so this never asks if the machine
 * is there.
 */
export function worker_step_is_due(
  sql: ReadSql,
  ticket: Ticket,
  options: ReadinessOptions,
): boolean {
  return (
    ticket.manager_archived_at === null &&
    !ticket.is_backlogged &&
    due_step_blocker(sql, ticket, options) === null
  );
}
/** Null: nobody wrote this command down, so its start asks. */
const command_state = (sql: ReadSql, ticket: Ticket) =>
  state_of(
    sql,
    ticket_owners(ticket),
    stage_commands(stage_definition(ticket.workflow, ticket.stage))[0]!.sha256,
  );
function due_step_blocker(sql: ReadSql, ticket: Ticket, options: ReadinessOptions): string | null {
  if (stage_definition(options.worker_type_definition, ticket.stage).is_terminal) {
    return `the Stage ${ticket.stage} is terminal`;
  }
  if (ticket.ticket_status !== 'empty') {
    return `the Ticket is at ${ticket.ticket_status}, so no worker step is due`;
  }
  if (ticket.step_attempt?.state === 'waiting')
    return 'the Paired stage opener already ran for this Stage entry';
  if (ticket.step_attempt?.state !== 'queued') return 'no Step Attempt is queued';
  if (copies_due(ticket)) return 'the files of the sent back proposal are being copied';
  if (gating_field(options.worker_type_definition, ticket.stage) === null) {
    return `the Stage ${ticket.stage} has no field for a worker to fill`;
  }
  // The checkout holds one step at a time. A step does not wait for the Worker's own turn: the
  // conversation holds its opener until that turn ends.
  if (command_run_is_live(sql, ticket.id, ticket.machine_id))
    return 'the last command is still being stopped';
  const github = github_blocker(sql, ticket.id, ticket.machine_id);
  if (github !== null) return github;
  // A command stage needs no model or backend: machine code runs it.
  const { command } = stage_definition(options.worker_type_definition, ticket.stage);
  if (command)
    return command_state(sql, ticket) === 'waiting'
      ? 'the User must allow the command first'
      : null;
  const model = ticket.employee_launch_model;
  const backend = ticket.employee_backend;
  if (model === null) return 'the Ticket has no saved model';
  if (known_conversation_backend_key(backend) === undefined)
    return `the backend ${backend} is not available in this build`;
  const row = sql.get<{
    enabled: number;
  }>('SELECT enabled FROM backend_model_enablement WHERE backend_key=? AND model_id=?', [
    backend,
    model,
  ]);
  if (row && !row.enabled) return `the model ${model} is disabled`;
  return null;
}
export function is_ready_for_worker_step(
  sql: ReadSql,
  ticket: Ticket,
  options: ReadinessOptions,
): boolean {
  return worker_step_blocker(sql, ticket, options) === null;
}
