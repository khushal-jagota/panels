import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import type { Database } from '../../../core/database/contracts.ts';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { COMMAND_BATCH_BYTES, COMMAND_BATCH_ITEMS } from '../../runtime/configuration.ts';
import { command_marker } from './facts.ts';

interface Position {
  conversation_id: string;
  sequence: number;
}

export function compact_commands(database: Database, db_path: string) {
  const path = db_path + '.command-cursor';
  let after: Position | undefined;
  return function batch(): boolean {
    after ??= existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as Position)
      : { conversation_id: '', sequence: 0 };
    const start = [after.conversation_id, after.sequence];
    const rows = database.read((sql) =>
      sql.all<Position & { bytes: number | null }>(
        `SELECT conversation_id,sequence,octet_length(command) AS bytes
         FROM conversation_fact_items WHERE (conversation_id,sequence)>(?,?)
         ORDER BY conversation_id,sequence LIMIT ?`,
        [...start, COMMAND_BATCH_ITEMS],
      ),
    );
    if (!rows.length) {
      // An older app can write full commands again after a rollback.
      if (existsSync(path)) unlinkSync(path);
      return false;
    }
    // Bound the write lock even when a short run of calls contains large commands.
    let bytes = 0;
    let last = rows[0];
    for (const row of rows) {
      if (bytes && bytes + (row.bytes ?? 0) > COMMAND_BATCH_BYTES) break;
      bytes += row.bytes ?? 0;
      last = row;
    }
    const { conversation_id, sequence } = last;
    const commands = !bytes
      ? []
      : database.read((sql) =>
          sql.all<Position & { command: string }>(
            `SELECT conversation_id,sequence,command FROM conversation_fact_items
             WHERE (conversation_id,sequence)>(?,?) AND (conversation_id,sequence)<=(?,?)
               AND command NOT IN ('','panels')`,
            [...start, conversation_id, sequence],
          ),
        );
    if (commands.length) {
      database.write(
        (tx) => {
          for (const row of commands)
            tx.run(
              'UPDATE conversation_fact_items SET command=? WHERE conversation_id=? AND sequence=? AND command=?',
              [command_marker(row.command), row.conversation_id, row.sequence, row.command],
            );
        },
        { changeSignal: 'silent', busyTimeoutMs: 0 },
      );
      // Only advance after commit. Replaying a batch skips the markers it already wrote.
      atomic_write_json(path, { conversation_id, sequence });
    }
    after = { conversation_id, sequence };
    return true;
  };
}
