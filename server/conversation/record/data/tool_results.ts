import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import type { ReadSql, TransactionSql } from '../../../core/database/contracts.ts';
import type { ConversationEventKind } from '../../events.ts';
import { conversation_event_payload_from_canonical_json } from '../codec.ts';

export const MIN_RESULT_BYTES = 1024;
const MIN_SAVING = 128;

export interface ResultKey {
  conversation_id: string;
  sequence: number;
}

export function expand_result(compressed: Buffer, bytes: number): Buffer {
  const decoded = zstdDecompressSync(compressed, {
    maxOutputLength: bytes,
    chunkSize: Math.min(bytes + 1, 256 * 1024),
  });
  if (decoded.length !== bytes) throw new Error('Tool result size mismatch');
  return decoded;
}

// Compress the original JSON, including legacy whitespace and escapes. SQL still needs the ID and status.
export function compress_result(payload: string) {
  if (Buffer.byteLength(payload) < MIN_RESULT_BYTES) return;
  const { detail, ...fields } = JSON.parse(payload);
  if (typeof detail !== 'string' || Buffer.byteLength(detail) < MIN_RESULT_BYTES) return;
  const original = Buffer.from(payload);
  const compressed = zstdCompressSync(original, {
    params: {
      [constants.ZSTD_c_compressionLevel]: 1,
      [constants.ZSTD_c_checksumFlag]: 1,
    },
  });
  const header = JSON.stringify({ detail: { zstd: original.length }, ...fields });
  if (original.length - compressed.length - Buffer.byteLength(header) <= MIN_SAVING) return;
  if (!expand_result(compressed, original.length).equals(original))
    throw new Error('Tool result did not round trip');
  return { header, compressed };
}

export function save_result(tx: TransactionSql, key: ResultKey, compressed: Buffer) {
  tx.run(
    'INSERT INTO conversation_tool_results(conversation_id,sequence,compressed) VALUES(?,?,?)',
    [key.conversation_id, key.sequence, compressed],
  );
}

export function event_json(sql: ReadSql, key: ResultKey, kind: string, payload: string): string {
  if (kind !== 'tool_call_finished' || !payload.startsWith('{"detail":{"zstd":')) return payload;
  const result = sql.get<{ compressed: Buffer }>(
    'SELECT compressed FROM conversation_tool_results WHERE conversation_id=? AND sequence=?',
    [key.conversation_id, key.sequence],
  );
  if (!result) throw new Error('Missing compressed tool result');
  return expand_result(result.compressed, JSON.parse(payload).detail.zstd).toString('utf8');
}

export function read_payload(
  sql: ReadSql,
  key: ResultKey,
  kind: ConversationEventKind,
  payload: string,
) {
  return conversation_event_payload_from_canonical_json(kind, event_json(sql, key, kind, payload));
}
