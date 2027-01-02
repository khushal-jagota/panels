import { is_record } from '../core/records.ts';

/** Visit both what the schedule displays and the inputs it replays, including repair stages. */
export function bind_schedule_accounts(
  ticket: unknown,
  missing: (program: string, machine: string) => string,
) {
  if (!is_record(ticket) || !is_record(ticket.input)) return;
  const input = ticket.input;
  const machine = typeof input.machine_id === 'string' ? input.machine_id : '';
  if (typeof input.employee_backend === 'string' && input.employee_account_id == null)
    input.employee_account_id = missing(input.employee_backend, machine);
  function reviewer(holder: Record<string, unknown>, key: string) {
    const value = holder[key];
    if (is_record(value) && value.kind === 'agent') reviewer(value, 'id');
    if (typeof value !== 'string') return;
    const slash = value.indexOf('/');
    if (slash < 1 || slash === value.lastIndexOf('/')) return;
    const program = value.slice(0, slash);
    if (!program.includes('@'))
      holder[key] = program + '@' + missing(program, machine) + value.slice(slash);
  }
  function stages(rows: unknown) {
    if (!Array.isArray(rows)) return;
    for (const stage of rows) {
      if (!is_record(stage)) continue;
      reviewer(stage, 'reviewer');
      stages(stage.after_fail);
    }
  }
  reviewer(input, 'ceiling_holder');
  for (const plan of [input.stage_reviewers, ticket.reviewers])
    if (is_record(plan)) for (const key of Object.keys(plan)) reviewer(plan, key);
  for (const workflow of [input.workflow, ticket.workflow, ticket.preset])
    if (is_record(workflow)) stages(workflow.stages);
}
