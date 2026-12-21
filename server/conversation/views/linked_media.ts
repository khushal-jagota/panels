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

/** Resolve each file once per delivery, outside the database read. Missing files stay links. */
export async function resolve_linked_media(
  runtime: ConversationViewRuntime,
  items: ConversationViewItem[],
) {
  const kinds = new Map<string, LinkedMedia[string]>();
  const exists = new Map<string, boolean>();
  for (const item of items) {
    if (item.kind !== 'row' || !item.linked_media) continue;
    for (const path of Object.keys(item.linked_media)) {
      if (!kinds.has(path)) {
        const { conversation, file } = conversationFileAddress(path)!;
        if (!exists.has(conversation))
          exists.set(conversation, runtime.store.read_conversation(conversation) !== null);
        const type = exists.get(conversation)
          ? await runtime.message_files.media_type_of(conversation, file).catch(() => null)
          : null;
        const kind = type?.split('/')[0];
        kinds.set(path, kind === 'image' || kind === 'video' ? kind : null);
      }
      item.linked_media[path] = kinds.get(path)!;
    }
  }
}
