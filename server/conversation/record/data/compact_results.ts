import type { Database } from '../../../core/database/contracts.ts';
import { COMMAND_BATCH_BYTES, COMMAND_BATCH_ITEMS } from '../../runtime/configuration.ts';
import { compress_result, MIN_RESULT_BYTES, save_result, type ResultKey } from './tool_results.ts';

export function compact_results(database: Database) {
  let after: ResultKey | undefined;
  return function batch(): boolean {
    after ??= database.read((sql) =>
      sql.get<ResultKey>('SELECT conversation_id,sequence FROM tool_result_progress WHERE id=1'),
    ) ?? { conversation_id: '', sequence: 0 };
    const start = [after.conversation_id, after.sequence];
    const rows = database.read((sql) =>
      sql.all<ResultKey & { bytes: number }>(
        `SELECT conversation_id,sequence,
       CASE WHEN kind='tool_call_finished' THEN octet_length(payload) ELSE 0 END AS bytes
       FROM conversation_events WHERE (conversation_id,sequence)>(?,?)
       ORDER BY conversation_id,sequence LIMIT ?`,
        [...start, COMMAND_BATCH_ITEMS],
      ),
    );
    if (!rows.length) return false;
    let bytes = 0;
    let last = rows[0];
    const candidates: ResultKey[] = [];
    for (const row of rows) {
      if (row.bytes >= MIN_RESULT_BYTES) {
        if (bytes && bytes + row.bytes > COMMAND_BATCH_BYTES) break;
        bytes += row.bytes;
        candidates.push(row);
      }
      last = row;
    }
    const originals = database.read((sql) =>
      candidates.map((key) => ({
        key,
        payload: sql.get<{ payload: string }>(
          "SELECT payload FROM conversation_events WHERE conversation_id=? AND sequence=? AND kind='tool_call_finished'",
          [key.conversation_id, key.sequence],
        )?.payload,
      })),
    );
    // Do all compression and verification before taking the write lock.
    const changes = originals.flatMap(({ key, payload }) => {
      const packed = payload && compress_result(payload);
      return packed ? [{ key, payload, packed }] : [];
    });
    if (changes.length)
      database.write(
        (tx) => {
          for (const { key, payload, packed } of changes) {
            // Storage changed, but navigation did not. Preserve any earlier pending work.
            const dirty = tx.get(
              "SELECT 1 FROM navigation_dirty WHERE kind='conversation_events' AND id=?",
              [key.conversation_id],
            );
            const updated = tx.run(
              `UPDATE conversation_events SET payload=? WHERE conversation_id=? AND sequence=?
          AND kind='tool_call_finished' AND payload=?`,
              [packed.header, key.conversation_id, key.sequence, payload],
            );
            if (updated.changes !== 1) throw new Error('Tool result changed during compression');
            save_result(tx, key, packed.compressed);
            if (!dirty)
              tx.run("DELETE FROM navigation_dirty WHERE kind='conversation_events' AND id=?", [
                key.conversation_id,
              ]);
          }
          tx.run(
            'INSERT OR REPLACE INTO tool_result_progress(id,conversation_id,sequence) VALUES(1,?,?)',
            [last.conversation_id, last.sequence],
          );
        },
        { changeSignal: 'silent', busyTimeoutMs: 0 },
      );
    after = last;
    return true;
  };
}
