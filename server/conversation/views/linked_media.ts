import type { Database } from '../../core/database/contracts.ts';
import { MessageText, media_size_entries, type MediaSize } from '../message_content.ts';
import { conversation_event_payload_from_canonical_json as decode } from '../record/codec.ts';
import type { ConversationEventKind } from '../events.ts';
import { conversationFileAddress } from '../logic/file_address.ts';
import { markdown_hrefs } from '../../files/catalog/links.ts';
import type { ConversationViewItem, ViewRowBody, LinkedMedia } from './contracts.ts';
import type { ConversationViewRuntime } from './routes.ts';

/** Keep the type beside the row. Its recorded text and deferred body bytes stay identical. */
export function linked_files(body: ViewRowBody): LinkedMedia | undefined {
  if (!('content' in body)) return;
  let links: LinkedMedia | undefined;
  for (const piece of body.content) {
    if (piece.piece !== 'text' || !piece.text.includes('/api/conversation/conversations/'))
      continue;
    for (const href of markdown_hrefs(piece.text)) {
      const path = href.replace(/^(?:https?:)?\/\/[^/]+/i, '').split(/[?#]/, 1)[0]!;
      if (conversationFileAddress(path)) (links ??= {})[path] = null;
    }
  }
  return links;
}

function media(type: string, size?: MediaSize | null): LinkedMedia[string] {
  const kind = type.split('/')[0];
  return kind === 'image' || kind === 'video' ? { kind, ...media_size_entries(size) } : null;
}

// A link can point to an attachment from a different conversation or an older page.
// The event log is append-only. Retain only file hints, never messages or file bytes.
type Index = { through: number; files: Map<string, LinkedMedia[string]> };
const MAX_CACHED_CONVERSATIONS = 16;
const MAX_CACHED_FILES = 65536;
const indexes = new WeakMap<Database, Map<string, Index>>();
function attachments(database: Database, ids: Set<string>) {
  let cache = indexes.get(database);
  if (!cache) {
    cache = new Map();
    indexes.set(database, cache);
  }
  const requested = Array.from(ids, (id) => [id, cache.get(id)?.through ?? 0]);
  const rows = database.read((sql) =>
    sql.all<{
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
        AND e.kind IN ('prompt','prompt_delivery_refused','prompt_delivery_uncertain',
          'prompt_discarded','message_to_owner','message_to_agent','agent_message','user_input_answered')
        AND instr(e.payload,'"stored_file_id"')>0`,
      [JSON.stringify(requested)],
    ),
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
  return result;
}

/** Streamed text has no row yet. Its existing HEAD request needs the same frame. */
export function attachment_size(database: Database, conversation: string, file: string) {
  const hint = attachments(database, new Set([conversation]))
    .get(conversation)
    ?.files.get(file);
  return hint?.width && hint.height ? { width: hint.width, height: hint.height } : null;
}

/** One batch per page or change. Only files without an attachment need the type sidecar. */
export async function resolve_linked_media(
  runtime: ConversationViewRuntime,
  items: ConversationViewItem[],
) {
  const paths = new Map<string, LinkedMedia[]>();
  for (const item of items) {
    if (item.kind !== 'row' || !item.linked_media) continue;
    for (const path of Object.keys(item.linked_media)) {
      const links = paths.get(path) ?? [];
      links.push(item.linked_media);
      paths.set(path, links);
    }
  }
  if (!paths.size) return;
  const requests = Array.from(paths, ([path, links]) => ({
    path,
    links,
    ...conversationFileAddress(path)!,
  }));
  const known = attachments(runtime.database, new Set(requests.map((r) => r.conversation)));
  const missing = [];
  for (const request of requests) {
    const { path, links, conversation, file } = request;
    const index = known.get(conversation);
    if (!index) continue;
    const hint = index.files.get(file);
    if (hint === undefined) missing.push(request);
    else for (const row of links) row[path] = hint;
  }
  for (let i = 0; i < missing.length; i += 8) {
    await Promise.all(
      missing.slice(i, i + 8).map(async ({ path, links, conversation, file }) => {
        const type = await runtime.message_files
          .media_type_of(conversation, file)
          .catch(() => null);
        if (!type) return;
        const hint = media(type);
        const index = known.get(conversation)!;
        if (!index.files.has(file)) index.files.set(file, hint);
        for (const row of links) row[path] = hint;
      }),
    );
  }
}
