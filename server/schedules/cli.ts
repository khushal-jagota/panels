import { reviewerLabel } from '../shared/identity.ts';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { send, emit, json } from '../cli/http.ts';
import { account_name } from '../agent_accounts/cli/read.ts';
import { use_ticket_account_ids } from '../agent_accounts/cli/names.ts';
import { read_json_input } from '../cli/input.ts';
import { scalar_text } from '../cli/text.ts';
import type { ScheduleDetails, ScheduleGroup, ScheduleSummary } from './contracts.ts';
import { cadence, when, outcome } from './logic/display.ts';

function summary(row: ScheduleSummary) {
  const { zone } = row.timing;
  const lines = [
    row.name +
      ' · ' +
      (row.kind === 'wake' ? 'Manager wake' : 'Ticket') +
      ' · ' +
      cadence(row.timing) +
      ' ' +
      zone,
  ];
  if (row.last_at !== null)
    lines.push(
      '  Last · ' + when(Number(scalar_text(row.last_at)), zone, 'year') + ' · ' + outcome(row),
    );
  lines.push(
    row.next_at === null
      ? '  No further runs.'
      : '  Next · ' + when(Number(scalar_text(row.next_at)), zone, 'year'),
  );
  return lines.join('\n');
}
function detail(row: ScheduleDetails, show: boolean, account: string | null = null) {
  const lines = [summary(row)];
  if (row.note !== null) lines.push('  Note · ' + row.note);
  if (row.ticket) {
    const { workflow, input, reviewers, supervisor, machine } = row.ticket;
    lines.push('  Supervisor · ' + supervisor, '  Machine · ' + machine);
    for (const stage of workflow.stages) {
      const reviewer = reviewers[stage.id];
      if (stage.is_terminal) {
        lines.push('  ' + stage.label);
        continue;
      }
      const label =
        reviewer === null
          ? 'None'
          : reviewer.kind === 'manager'
            ? supervisor
            : reviewerLabel(reviewer);
      lines.push(
        '  ' +
          stage.label +
          ' · ' +
          (stage.ownership_mode === 'worker' ? 'Worker owned' : 'Paired') +
          ' · Reviewer ' +
          label,
      );
    }
    if (show)
      lines.push(
        '  Saved Ticket inputs',
        json(input, { indent: 2 }),
        '  Saved workflow',
        json(workflow, { indent: 2 }),
      );
    else
      lines.push(
        '  Model · ' + input.employee_backend + ' / ' + input.employee_launch_model,
        ...(account === null ? [] : ['  Account · ' + account]),
        '  Brief · ' + (input.brief || 'The Worker drafts the Brief.'),
      );
  }
  return lines.join('\n');
}
export async function run_schedule_command(inv: Invocation): Promise<CommandResult> {
  const v = inv.values,
    action = inv.command.path[1];
  const root = '/api/schedules';
  if (action === 'list') {
    type Rows = (ScheduleSummary | ScheduleGroup)[];
    // The machine relay wraps non-object JSON answers in a data field.
    const response: Rows | { data: Rows } = await send(inv, 'GET', root);
    const rows = Array.isArray(response) ? response : response.data;
    const text = rows
      .map((row) =>
        'schedules' in row ? [row.manager, ...row.schedules.map(summary)].join('\n') : summary(row),
      )
      .join('\n\n');
    return emit(rows, v.as_json, text || 'No schedules.');
  }
  const path = root + '/' + encodeURIComponent(v.name);
  if (action === 'stop') {
    const result = await send(inv, 'DELETE', path);
    return emit(result, v.as_json, 'Stopped · ' + v.name + '\nNo further runs.');
  }
  if (action === 'show') {
    const row = await send(inv, 'GET', path);
    return emit(row, v.as_json, detail(row, true));
  }
  const body: Record<string, unknown> = {};
  for (const key of ['zone', 'once', 'note']) if (v[key] != null) body[key] = v[key];
  if (v.daily) body.daily = true;
  if (v.weekly != null) body.weekly = v.weekly.toLowerCase().split(',');
  if (v.at != null) body.times = v.at.split(',');
  if (v.input_json != null || (action === 'create' && v.note == null))
    body.ticket = await read_json_input(inv, 'Ticket');
  if (body.ticket)
    await use_ticket_account_ids(inv, body.ticket as Record<string, unknown>, async () =>
      action === 'edit' ? ((await send(inv, 'GET', path)).ticket?.input ?? {}) : {},
    );
  const row = await send(inv, action === 'create' ? 'POST' : 'PATCH', path, { json_body: body });
  const account = await account_name(inv, row.ticket?.input.employee_account_id);
  return emit(
    row,
    v.as_json,
    (action === 'create' ? 'Scheduled' : 'Updated') + ' · ' + detail(row, false, account),
  );
}
