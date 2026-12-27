import type { ClientIdentity } from '../client_versions/contracts.ts';
import type { ManagerPageDocument } from '../managers/contracts.ts';
import { change_blocks, is_page_document } from '../managers/logic/documents.ts';
import type { Block } from '../shared/pages.ts';

/**
 * An iPhone build that does not know the html block shows nothing for it, so the app gets a line
 * with a link. The end of the address says that the link was HTML, as in `shown_pages.ts`.
 */
export function html_blocks_as_links<Saved extends { page: ManagerPageDocument | null }>(
  client: ClientIdentity | null,
  saved: Saved,
): Saved {
  if (client?.kind !== 'ios' || !saved.page) return saved;
  const page = change_blocks(saved.page, (block): Block => {
    if (block.type !== 'html') return block;
    const name = (block.title ?? '').replace(/\s+/g, ' ').trim();
    const label = (name || 'HTML').replace(/[\\[\]]/g, '\\$&');
    const mark = `?shown=${name ? 'named' : 'unnamed'}`;
    return { type: 'text', id: block.id, text: `[${label}](${block.file}${mark})` };
  });
  return { ...saved, page };
}

/** The app sends the whole page for one tick. Each link goes back to the block that it stands for. */
export function links_as_html_blocks(
  client: ClientIdentity | null,
  sent: unknown,
  saved: ManagerPageDocument | null,
): unknown {
  if (client?.kind !== 'ios' || !saved || !is_page_document(sent)) return sent;
  const html = new Map<string, Block>();
  change_blocks(saved, (block) => {
    if (block.type === 'html') html.set(block.id, block);
    return block;
  });
  return change_blocks(sent, (block) =>
    block.type === 'text' ? (html.get(block.id) ?? block) : block,
  );
}
