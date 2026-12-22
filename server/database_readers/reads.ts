/** The reads that a reader thread can run, by name. Each one is a plain function of a read-only
 * connection and its input: it takes no fact from memory, because an edit cannot reach a reader. */
import type { ReadSql } from '../core/database/contracts.ts';
import { read_ticket_list } from '../tickets/list_read.ts';

const READS = { ticket_list: read_ticket_list };
export type ReadName = keyof typeof READS;
export type ReadInput<Name extends ReadName> = Parameters<(typeof READS)[Name]>[1];

/** One read, as the finished JSON answer. A thread and the main line both answer with this. */
export function answer<Name extends ReadName>(
  sql: ReadSql,
  name: Name,
  input: ReadInput<Name>,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify(READS[name](sql, input)));
}
