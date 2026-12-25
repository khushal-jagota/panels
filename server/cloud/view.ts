import type { ReadSql } from '../core/database/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { judge_presence } from '../executor/logic/presence.ts';
import { waiting_work } from '../executor/waiting_work.ts';
import { machine_is_removed } from '../machines/data.ts';
import type { CloudComputerRow, CloudView } from '../shared/cloud.ts';
import { read_work } from '../work_moves/data.ts';
import { work_on_machine } from '../work_moves/removed_machine.ts';
import { accounts_connected, list_cloud_computers, read_cloud_computer } from './data.ts';
import type { CloudComputer } from './data.ts';

/** Null for a machine that is no cloud computer. It asks only the database, so reader threads can use it. */
export function cloud_view(sql: ReadSql, machine_id: string): CloudView | null {
  const computer = read_cloud_computer(sql, machine_id);
  return computer === null ? null : view_of(sql, computer);
}
function view_of(sql: ReadSql, computer: CloudComputer): CloudView {
  const { machine_id, problem, problem_since_ms, starting_since_ms, waking_since_ms } = computer;
  if (problem?.kind === 'first_sign_in')
    return { state: 'waits_for_setup', since_ms: problem_since_ms!, problem: null };
  if (problem !== null)
    return {
      state: problem.kind === 'plan_full' ? 'waits_for_computer' : 'stopped',
      since_ms: problem_since_ms!,
      problem,
    };
  const view = (state: CloudView['state'], since_ms: number) => ({ state, since_ms, problem });
  const presence = read_presence(sql, machine_id);
  const { presence: judged, since_ms } = judge_presence(presence, now_ms());
  if (presence?.identity == null) {
    if (!waiting_work(sql, machine_id)) return view('asleep', starting_since_ms);
    return view(accounts_connected(sql) ? 'starting' : 'waits_for_setup', starting_since_ms);
  }
  if (judged === 'present') return view('working', since_ms!);
  if (judged === 'asleep' && waking_since_ms === null) return view('asleep', since_ms!);
  return view('waking', waking_since_ms ?? since_ms!);
}
/** A finished Ticket has no row here, except while its computer keeps work that a person must see. */
export function cloud_computer_rows(sql: ReadSql): CloudComputerRow[] {
  return list_cloud_computers(sql)
    .filter(({ machine_id }) => !machine_is_removed(sql, machine_id))
    .map((computer) => {
      const { machine_id } = computer;
      const last_ticket = sql.get<{ id: string }>('SELECT id FROM tickets WHERE machine_id=?', [
        machine_id,
      ]);
      const owner =
        work_on_machine(sql, machine_id)[0] ??
        (last_ticket && { kind: 'ticket' as const, id: last_ticket.id });
      return {
        ...view_of(sql, computer),
        machine_id,
        owner:
          owner === undefined || owner.kind === 'chief'
            ? null
            : { ...owner, title: read_work(sql, owner).title },
      };
    });
}
