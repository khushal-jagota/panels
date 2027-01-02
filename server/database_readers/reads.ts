/** The reads that a reader thread can run, by name. Each one is a plain function of a read-only
 * connection and its input: it takes no fact from memory, because an edit cannot reach a reader. */
import { handover } from '../conversation/runtime/handover.ts';
import { read_attachment_hints } from '../conversation/views/attachment_hints.ts';
import { read_opening, read_view_page } from '../conversation/views/opening.ts';
import type { ReadAccess, ReadSql } from '../core/database/contracts.ts';
import { read_ticket_list } from '../tickets/list_read.ts';
import { read_manager_workspace } from '../managers/views.ts';
import { personal_skills } from '../skills/personal.ts';
import { read_skill_view } from '../skills/service.ts';
import { read_notebook, type AskedNotebook } from '../notebook/index.ts';
import { read_schedules } from '../schedules/read.ts';
import { read_idle_agents } from '../watches/idle_agents.ts';
import { notebook_parts } from '../notebook_parts.ts';
import { count_month } from '../wrapped/data.ts';
import { read_versions } from '../resource_versions/read.ts';

const reads = {
  schedules: read_schedules,
  notebook: (sql: ReadSql, input: AskedNotebook) => read_notebook(sql, input, notebook_parts),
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
