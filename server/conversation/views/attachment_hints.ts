import { OUTCOME_KINDS_SQL } from '../record/data/sender.ts';
import type { ReadAccess, ReadSql } from '../../core/database/contracts.ts';
import { MessageText, media_size_entries, type MediaSize } from '../message_content.ts';
import { conversation_event_payload_from_canonical_json as decode } from '../record/codec.ts';
import type { ConversationEventKind } from '../events.ts';
import type { LinkedMedia } from './contracts.ts';

export function media(type: string, size?: MediaSize | null): LinkedMedia[string] {
  const kind = type.split('/')[0];
  return kind === 'image' || kind === 'video' ? { kind, ...media_size_entries(size) } : null;
}

type Index = { through: number; files: Map<string, LinkedMedia[string]> };
const MAX_CACHED_CONVERSATIONS = 16;
const MAX_CACHED_FILES = 65536;
const indexes = new WeakMap<ReadAccess, Map<string, Index>>();
export type FileRequest = { conversation: string; file: string };
export function read_attachment_hints(sql: ReadSql, requests: FileRequest[], database: ReadAccess) {
  const ids = new Set(requests.map((r) => r.conversation));
  let cache = indexes.get(database);
  if (!cache) {
    cache = new Map();
    indexes.set(database, cache);
  }
  const requested = Array.from(ids, (id) => [id, cache.get(id)?.through ?? 0]);
  const rows = sql.all<{
    id: string;
    latest: number;
    kind: ConversationEventKind | null;
    payload: string | null;
  }>(
    `SELECT c.conversation_id AS id,c.latest_sequence AS latest,e.kind,e.payload
      FROM json_each(?) AS request
      CROSS JOIN conversations c ON c.conversation_id=json_extract(request.value,'$[0]')
      LEFT JOIN conversation_events e INDEXED BY conversation_event_kind
        ON e.conversation_id=c.conversation_id AND e.sequence>json_extract(request.value,'$[1]')
        AND e.kind IN (${OUTCOME_KINDS_SQL},'message_to_owner','message_to_agent','agent_message','user_input_answered')
        AND instr(e.payload,'"stored_file_id"')>0`,
    [JSON.stringify(requested)],
  );
  const result = new Map<string, Index>();
  for (const { id, latest, kind, payload } of rows) {
    const index = result.get(id) ??
      cache.get(id) ?? { through: 0, files: new Map<string, LinkedMedia[string]>() };
    result.set(id, index);
    index.through = latest;
    if (!kind || !payload) continue;
    const event = decode(kind, payload);
    const pieces =
      event.kind === 'user_input_answered'
        ? event.answers.flatMap((a) => a.attachments ?? [])
        : 'content' in event
          ? event.content
          : [];
    for (const piece of pieces) {
      if (piece instanceof MessageText) continue;
      index.files.set(piece.stored_file_id, media(piece.media_type, piece.media_size));
    }
  }
  for (const [id, index] of result) {
    cache.delete(id);
    cache.set(id, index);
  }
  let count = 0;
  for (const entry of cache.values()) count += entry.files.size;
  while (cache.size > MAX_CACHED_CONVERSATIONS || count > MAX_CACHED_FILES) {
    const oldest = cache.keys().next().value!;
    count -= cache.get(oldest)!.files.size;
    cache.delete(oldest);
  }
  return requests.map(({ conversation, file }) => {
    const index = result.get(conversation);
    if (!index) return 'absent';
    const hint = index.files.get(file);
    return hint === undefined ? 'missing' : hint;
  });
}
