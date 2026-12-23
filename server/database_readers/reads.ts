/** The reads that a reader thread can run, by name. Each one is a plain function of a read-only
 * connection and its input: it takes no fact from memory, because an edit cannot reach a reader. */
import type { ReadSql } from '../core/database/contracts.ts';
import { read_ticket_list } from '../tickets/list_read.ts';
import { read_manager_workspace } from '../managers/views.ts';
import { read_versions } from '../resource_versions/read.ts';

const reads = {
  ticket_list: read_ticket_list,
  resource_versions: read_versions,
  manager_workspace: read_manager_workspace,
};
export type ReadName = keyof typeof reads;
export type ReadInput<Name extends ReadName> = Parameters<(typeof reads)[Name]>[1];
const READS: { [K in ReadName]: (sql: ReadSql, input: ReadInput<K>) => unknown } = reads;

/** One read, as the finished JSON answer. A thread and the main line both answer with this. */
export function answer<Name extends ReadName>(
  sql: ReadSql,
  name: Name,
  input: ReadInput<Name>,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify(READS[name](sql, input)));
}
