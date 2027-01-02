/** The reads that a reader thread can run, by name. Each one is a plain function of a read-only
 * connection and its input: it takes no fact from memory, because an edit cannot reach a reader. */
import { read_days, read_event, read_event_file } from '../calendar/reads/events.ts';
import { read_setup } from '../calendar/reads/setup.ts';
import { handover } from '../conversation/runtime/handover.ts';
import { read_attachment_hints } from '../conversation/views/attachment_hints.ts';
import { read_opening, read_view_page } from '../conversation/views/opening.ts';
import type { ReadAccess, ReadSql } from '../core/database/contracts.ts';
import type { DaysQuestion, EventQuestion } from '../shared/calendar.ts';
import type { Asker } from '../shared/identity.ts';
import { read_ticket_list } from '../tickets/list_read.ts';
import { read_manager_workspace } from '../managers/views.ts';
import { personal_skills } from '../skills/personal.ts';
import { read_skill_view } from '../skills/service.ts';
import { read_schedules } from '../schedules/read.ts';
import { read_idle_agents } from '../watches/idle_agents.ts';
import { count_month } from '../wrapped/data.ts';
import { read_versions } from '../resource_versions/read.ts';

const reads = {
  schedules: read_schedules,
  skills: read_skill_view,
  personal_skills,
  idle_agents: read_idle_agents,
  attachment_hints: read_attachment_hints,
  conversation_handover: (sql: ReadSql, input: { conversation_id: string; retry: boolean }) =>
    handover(sql, input.conversation_id, input.retry),
  conversation_opening: read_opening,
  conversation_page: read_view_page,
  ticket_list: read_ticket_list,
  resource_versions: read_versions,
  manager_workspace: read_manager_workspace,
  wrapped_month: count_month,
  calendar_days: (sql: ReadSql, input: { viewer: Asker; question: DaysQuestion; now: string }) =>
    read_days(sql, input.viewer, input.question, input.now),
  calendar_event: (sql: ReadSql, input: { viewer: Asker; question: EventQuestion; now: string }) =>
    read_event(sql, input.viewer, input.question, input.now),
  calendar_event_file: (sql: ReadSql, input: { question: EventQuestion; now: string }) =>
    read_event_file(sql, input.question, input.now),
  calendar_setup: (sql: ReadSql, input: { viewer: Asker }) => read_setup(sql, input.viewer),
};
export type ReadName = keyof typeof reads;
export type ReadInput<Name extends ReadName> = Parameters<(typeof reads)[Name]>[1];
const READS: {
  [K in ReadName]: (sql: ReadSql, input: ReadInput<K>, database: ReadAccess) => unknown;
} = reads;

/** One read, as the finished JSON answer. A thread and the main line both answer with this. */
export function answer<Name extends ReadName>(
  database: ReadAccess,
  name: Name,
  input: ReadInput<Name>,
): Uint8Array<ArrayBuffer> {
  return database.read((sql) =>
    new TextEncoder().encode(JSON.stringify(READS[name](sql, input, database))),
  );
}
