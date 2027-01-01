import { instruction_file_names } from '../agent_homes/agent_home.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import type { StartingHome } from '../executor/wire.generated.ts';
import type { Ticket } from '../tickets/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket } from '../tickets/data/index.ts';
import type { StageDefinition } from '../worker_types/contracts.ts';
import type { FileSet } from './contracts.ts';
import { read_starting_files } from './data.ts';
import { stage_files, type ListedFile, type StagesInFiles } from './stage_files.ts';

export function read_stages_in_files(sql: ReadSql, ticket_id: string): StagesInFiles {
  const row = sql.get<{ stages: string }>(
    'SELECT stages FROM ticket_stage_files WHERE ticket_id=?',
    [ticket_id],
  );
  return row ? (JSON.parse(row.stages) as StageDefinition[]) : null;
}
/** A Ticket keeps the way that its first conversation started, because its folder keeps its files. */
export function choose_ticket_instructions(database: Database, ticket: Ticket, now: number): void {
  database.write((tx) => {
    if (tx.get('SELECT 1 FROM ticket_conversations WHERE ticket_id=?', [ticket.id])) return;
    const in_files =
      read_starting_files(tx, 'worker').length > 0 &&
      read_presence(tx, ticket.machine_id)?.lease?.writes_starting_files === true;
    apply(tx, 'stages_put_in_files', ticket.id, { in_files, now });
  });
}
function home_of(files: readonly ListedFile[]): StartingHome {
  const names = instruction_file_names();
  const own = files.find((file) => names.includes(file.path));
  const listed = files.filter((file) => file.read_when && !names.includes(file.path));
  const list = listed.map((file) => `- \`${file.path}\`: ${file.read_when}`).join('\n');
  return {
    instructions: [
      ...(own ? [own.text.trim()] : []),
      ...(list ? [`## The files of your home\n\n${list}`] : []),
    ].join('\n\n'),
    files: files
      .filter((file) => !names.includes(file.path))
      .map(({ path, text }) => ({ path, text })),
  };
}
const sets = (sql: ReadSql, ...names: FileSet[]): ListedFile[] => {
  // A file of a later set takes the place of the file with the same path.
  const files = new Map(
    names.flatMap((name) => read_starting_files(sql, name)).map((file) => [file.path, file]),
  );
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
};
export function ticket_starting_home(sql: ReadSql, ticket_id: string): StartingHome | null {
  const stages = read_stages_in_files(sql, ticket_id);
  if (!stages) return null;
  const { workflow, worker_type } = read_ticket(sql, ticket_id);
  const of_stages = stage_files(workflow, stages);
  const taken = new Set(of_stages.map(({ path }) => path));
  const own = sets(sql, 'worker', ...(worker_type ? [`worker-type:${worker_type}` as const] : []));
  return home_of([...own.filter(({ path }) => !taken.has(path)), ...of_stages]);
}
export function supervisor_starting_home(
  sql: ReadSql,
  kind: 'manager' | 'chief',
): StartingHome | null {
  const files = sets(sql, kind);
  return files.length ? home_of(files) : null;
}
