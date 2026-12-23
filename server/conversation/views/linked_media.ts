import { read_answer } from '../../database_readers/index.ts';
import { media, type FileRequest, type read_attachment_hints } from './attachment_hints.ts';
import { conversationFileAddress } from '../logic/file_address.ts';
import { markdown_hrefs } from '../../files/catalog/links.ts';
import type { ConversationViewItem, ViewRowBody, LinkedMedia } from './contracts.ts';
import type { ConversationViewRuntime } from './routes.ts';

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

type Services = Pick<ConversationViewRuntime, 'database' | 'readers'>;
async function hints(
  services: Services,
  files: FileRequest[],
): Promise<ReturnType<typeof read_attachment_hints>> {
  const body = await read_answer(services, 'attachment_hints', files, 'long');
  return JSON.parse(body.toString());
}

export async function attachment_size(services: Services, conversation: string, file: string) {
  const [hint] = await hints(services, [{ conversation, file }]);
  return hint !== 'missing' && hint?.width && hint.height
    ? { width: hint.width, height: hint.height }
    : null;
}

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
  const known = await hints(
    runtime,
    requests.map(({ conversation, file }) => ({ conversation, file })),
  );
  const missing = [];
  for (const [i, request] of requests.entries()) {
    const { path, links } = request;
    const hint = known[i]!;
    if (hint === 'missing') missing.push(request);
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
        for (const row of links) row[path] = hint;
      }),
    );
  }
}
