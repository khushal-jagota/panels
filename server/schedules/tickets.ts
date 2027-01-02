import { bind_schedule_accounts } from './accounts.ts';
import { admitCommand } from '../core/authority/intake.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { ticket_creation_options, write_create_ticket } from '../tickets/routes.ts';
import { resolve_ticket_creation_context } from '../tickets/data/index.ts';
import type { Json } from '../tickets/views.ts';
import { keep_stage_designs } from '../worker_types/stage_designs.ts';
import type { SavedTicket } from './contracts.ts';

/** Patch the original creation input. Review choices and workflows each replace a whole plan. */
export function ticket_input(changes: Json, prior?: SavedTicket | null) {
  const input = { ...prior?.input };
  // A new workflow can reuse stage IDs with a different meaning. Never inherit
  // a review decision or question silently, even when the keys happen to fit.
  const replacesWorkflow =
    'workflow' in changes ||
    ('worker_type' in changes &&
      (changes.worker_type !== input.worker_type || 'workflow' in input));
  if (prior && replacesWorkflow) {
    const missing: string[] = [];
    if (
      ('stage_reviewers' in input || input.ceiling != null) &&
      !('stage_reviewers' in changes || 'ceiling' in changes)
    )
      missing.push('Set stage_reviewers or a ceiling for the new stages.');
    if ('stage_review_questions' in input && !('stage_review_questions' in changes))
      missing.push(
        'Supply stage_review_questions for the new stages, or {} to clear the questions.',
      );
    if (missing.length) throw new PlannerError('validation', missing.join(' '));
  }
  if ('stage_reviewers' in changes) {
    delete input.ceiling;
    delete input.ceiling_holder;
  }
  if ('ceiling' in changes || 'ceiling_holder' in changes) delete input.stage_reviewers;
  if ('project' in changes) delete input.project_id;
  if ('project_id' in changes) delete input.project;
  if ('worker_type' in changes) {
    delete input.workflow;
    delete input.employee_backend;
  }
  if (
    'worker_type' in changes ||
    ('employee_backend' in changes && changes.employee_backend !== input.employee_backend)
  ) {
    delete input.employee_launch_model;
    delete input.employee_launch_reasoning_effort;
    delete input.employee_account_id;
  }
  if ('employee_launch_model' in changes) delete input.employee_launch_reasoning_effort;
  return { ...input, ...changes };
}
export function reuses_saved_model(input: Json, prior?: SavedTicket | null) {
  return (
    !!prior &&
    input.employee_backend === prior.input.employee_backend &&
    input.employee_launch_model === prior.input.employee_launch_model
  );
}

export function save_ticket(
  sql: TransactionSql,
  actor: Principal,
  changes: Json,
  now: number,
  prior?: SavedTicket | null,
): SavedTicket {
  const input = ticket_input(changes, prior);
  admitCommand(sql, actor, 'POST', '/api/tickets', {}, input);
  const options = ticket_creation_options(sql, input, actor, now);
  if (options.workflow) options.workflow = keep_stage_designs(sql, options.workflow);
  if (!('worker_type' in changes) && !options.workflow)
    options.saved_preset = prior?.preset ?? prior?.workflow;
  const { context, workflow, preset, plan, m } = resolve_ticket_creation_context(sql, options);
  if (input.employee_backend != null && !input.employee_account_id)
    throw new PlannerError('validation', 'Choose an account for the scheduled Worker.');
  if (options.workflow) {
    const { label, guidance, stages, fields } = options.workflow;
    input.workflow = { label, guidance, stages, fields };
  }
  if (input.project != null) {
    delete input.project;
    input.project_id = context.project_id;
  }
  const supervisor = sql.get<{ title: string }>('SELECT title FROM managers WHERE id=?', [
    m,
  ])!.title;
  const machine = sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [
    context.machine_id,
  ])!.name;
  const saved = {
    input: { ...input, ...context.launch_configuration, machine_id: context.machine_id },
    workflow,
    preset: preset === workflow ? undefined : preset,
    reviewers: plan,
    supervisor,
    machine,
  };
  require_saved_accounts(saved);
  return saved;
}
function require_saved_accounts(ticket: SavedTicket) {
  if (!ticket.input.employee_backend || !ticket.input.employee_account_id)
    throw new PlannerError('validation', 'Choose a program and account for the scheduled Worker.');
  bind_schedule_accounts(ticket, (program) => {
    throw new PlannerError('validation', `Choose an account for ${program} in the schedule.`);
  });
}

export function create_scheduled_ticket(
  tx: TransactionSql,
  actor: Principal,
  ticket: SavedTicket,
  now: number,
) {
  require_saved_accounts(ticket);
  admitCommand(tx, actor, 'POST', '/api/tickets', {}, ticket.input);
  return write_create_ticket(tx, ticket.input, actor, now, ticket.preset ?? ticket.workflow)
    .id as string;
}
