import { CLI_COMMAND } from '../cli/command_name.ts';
import { reviewerLabel } from '../shared/identity.ts';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { send, emit, fail_validation, json } from '../cli/http.ts';
import { account_name } from '../agent_accounts/cli/read.ts';
import { use_ticket_account_ids } from '../agent_accounts/cli/names.ts';
import { read_json_input } from '../cli/input.ts';
import { scalar_text } from '../cli/text.ts';
import { read_watch_list, run_watch_command, script_summary } from '../watches/cli.ts';
import type { WatchSummary } from '../watches/contracts.ts';
import type {
  ChartSchedule,
  ScheduleDetails,
  ScheduleGroup,
  ScheduleSummary,
} from './contracts.ts';
import { cadence, when, outcome, schedule_status } from './logic/display.ts';

function summary(row: ScheduleSummary) {
  const { zone } = row.timing;
  const lines = [
    row.name +
      ' · ' +
      (row.kind === 'wake' ? 'Manager wake' : 'Worker') +
      ' · ' +
      ('once' in row.timing.repeat
        ? row.timing.repeat.once + ' at ' + row.timing.times[0]
        : cadence(row.timing)) +
      ' ' +
      zone,
  ];
  if (row.last_at !== null)
    lines.push(
      '  Last · ' + when(Number(scalar_text(row.last_at)), zone, 'year') + ' · ' + outcome(row),
    );
  const next = row.next_at === null ? null : Number(scalar_text(row.next_at));
  const status = schedule_status({ ...row, next_at: next }, Date.now() / 1000);
  lines.push('  ' + (status ?? 'Next · ' + when(next!, zone, 'year')));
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
        '  Saved Worker inputs',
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
const root = '/api/schedules';
type Schedule = (
  ScheduleSummary | (WatchSummary & { kind: 'script' }) | (ChartSchedule & { kind: 'chart' })
) & { manager?: string };

async function rows<T>(inv: Invocation, path: string): Promise<T[]> {
  // The machine relay wraps non-object JSON answers in a data field.
  const response: T[] | { data: T[] } = await send(
    inv,
    'GET',
    path,
    inv.values.all ? { params: { all: 1 } } : {},
  );
  return Array.isArray(response) ? response : response.data;
}

async function schedules(inv: Invocation): Promise<Schedule[]> {
  const [plain, { groups }, charts] = await Promise.all([
    rows<ScheduleSummary | ScheduleGroup>(inv, root),
    read_watch_list(inv),
    rows<ChartSchedule>(inv, root + '/list/charts'),
  ]);
  return [
    ...plain.flatMap((row) =>
      'schedules' in row ? row.schedules.map((item) => ({ ...item, manager: row.manager })) : [row],
    ),
    ...groups.flatMap(({ manager, scripts }) =>
      scripts.map((row) => ({ ...row, manager, kind: 'script' as const })),
    ),
    ...charts.map((row) => ({ ...row, kind: 'chart' as const })),
  ];
}

function describe(row: Schedule): string {
  if (row.kind === 'script') return 'Script · ' + script_summary(row);
  if (row.kind !== 'chart') return summary(row);
  const lines = [
    `${row.name} · Chart · Daily at ${row.local_time} ${row.zone} · ${row.on ? 'On' : 'Off'}`,
  ];
  if (row.ticket_title) lines.push('  Worker · ' + row.ticket_title);
  if (row.last_at != null)
    lines.push(
      '  Last · ' +
        when(Number(scalar_text(row.last_at)), row.zone, 'year') +
        ' · ' +
        (row.failed ? 'Failed. ' : '') +
        (row.result ?? 'No result'),
    );
  return lines.join('\n');
}

async function select(inv: Invocation): Promise<Schedule> {
  const { name, kind, id } = inv.values;
  const matches = (await schedules(inv)).filter(
    (row) =>
      row.name === name && (kind == null || row.kind === kind) && (id == null || row.id === id),
  );
  if (!matches.length)
    fail_validation(inv, `No matching schedule. Check ${CLI_COMMAND} schedule list.`);
  if (matches.length > 1)
    fail_validation(
      inv,
      `More than one schedule matches. Supply --kind or --id from ${CLI_COMMAND} schedule list --json.`,
    );
  return matches[0]!;
}

async function control(
  inv: Invocation,
  row: Schedule,
  change: { on: boolean } | { times: string[]; once?: string } | { every_minutes: number },
): Promise<CommandResult> {
  if (!row.id) fail_validation(inv, 'This schedule has no ID.');
  const result = await send(inv, 'POST', root + '/edit/control', {
    json_body: {
      kind: row.kind,
      id: row.id,
      ...(row.kind === 'chart' ? { revision: row.revision } : {}),
      ...change,
    },
  });
  const label = 'on' in change ? (change.on ? 'On' : 'Off') : 'Updated';
  return emit(result, inv.values.as_json, label + ' · ' + row.name);
}

export async function run_schedule_command(inv: Invocation): Promise<CommandResult> {
  const v = inv.values,
    action = inv.command.path[1];
  if (action === 'guide' || action === 'test') return run_watch_command(inv);
  if (action === 'list') {
    const list = await schedules(inv);
    const text = list
      .map(
        (row) =>
          (row.manager ? row.manager + ' · ' : '') +
          describe(row) +
          (v.all && row.id ? '\n  ID · ' + row.id : ''),
      )
      .join('\n\n');
    return emit(list, v.as_json, text || 'No schedules.');
  }
  const path = root + '/' + encodeURIComponent(v.name);
  const current = action === 'create' ? null : await select(inv);
  if (current && action === 'stop') {
    if (current.kind === 'script' || current.kind === 'chart')
      fail_validation(inv, `Use ${CLI_COMMAND} schedule off to pause a script or chart.`);
    const result = await send(inv, 'DELETE', path);
    return emit(result, v.as_json, 'Stopped · ' + v.name + '\nNo further runs.');
  }
  if (current && (action === 'on' || action === 'off'))
    return control(inv, current, { on: action === 'on' });
  if (current && action === 'show') {
    if (current.kind === 'script')
      return run_watch_command(v.all ? { ...inv, values: { ...v, name: current.id } } : inv);
    if (v.all || current.kind === 'chart') return emit(current, v.as_json, describe(current));
    const row = await send(inv, 'GET', path);
    return emit(row, v.as_json, detail(row, true));
  }
  const body: Record<string, unknown> = {};
  for (const key of ['zone', 'once']) if (v[key] != null) body[key] = v[key];
  if (v.daily) body.daily = true;
  if (v.weekly != null) body.weekly = v.weekly.toLowerCase().split(',');
  if (v.at != null) body.times = v.at.split(',');
  if (current?.kind === 'chart') {
    if (
      v.script != null ||
      v.note != null ||
      v.input_json != null ||
      v.every != null ||
      v.once != null ||
      v.weekly != null ||
      v.zone != null ||
      !v.at ||
      v.at.includes(',')
    )
      fail_validation(
        inv,
        'For a chart, give one daily time with --at HH:MM. The home sets its time zone.',
      );
    return control(inv, current, { times: [v.at] });
  }
  if (current?.kind === 'script' || (!current && v.script != null)) {
    if (v.note != null || v.input_json != null)
      fail_validation(inv, 'A script cannot take --note or --input-json.');
    const clockFields = Object.keys(body).length;
    if (clockFields && v.every != null) fail_validation(inv, 'Choose --every or a clock time.');
    if (current && v.script == null) {
      if (v.every != null) return control(inv, current, { every_minutes: v.every });
      if (clockFields === 1 && v.at != null)
        return control(inv, current, { times: v.at.split(',') });
      if (!clockFields) fail_validation(inv, 'Supply a script or a new time.');
    }
    return run_watch_command(inv, clockFields ? body : undefined);
  }
  if (v.script != null || v.every != null)
    fail_validation(inv, 'Only scripts take --script or --every.');
  if (current && v.all) {
    // As the User does: the text of a schedule belongs to its agent, and its time does not.
    if (
      !v.at ||
      v.note != null ||
      v.input_json != null ||
      Object.keys(body).some((key) => !['times', 'once'].includes(key))
    )
      fail_validation(
        inv,
        'With --all, change only the time: --at, and --once for a one-time schedule.',
      );
    return control(inv, current, {
      times: v.at.split(','),
      ...(v.once == null ? {} : { once: v.once }),
    });
  }
  if (v.note != null) body.note = v.note;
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
