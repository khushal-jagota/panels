import { a_program_asks_first } from '../agent_access/pages.ts';
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { conversationFileHref } from '../conversation/logic/file_address.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { page_file_id, replace_message_pages } from '../shared/message_pages.ts';

/** Also an open tab or a Mac app from before closed pages, while a program asks first. */
export const gets_page_links = (sql: ReadSql, client: ClientIdentity | null | undefined): boolean =>
  client?.kind === 'ios' ||
  (!!client && client.kind !== 'cli' && !client.closed_pages && a_program_asks_first(sql));

/**
 * The iPhone app finds no HTML in a message itself. It gets a link to the kept copy of each page.
 * It draws a link that stands alone as the page, and an older app opens the link.
 * A file in a message without saved pages can differ from the file that the agent sent, so it
 * stays as written.
 */
export function pages_as_file_links<P extends object>(
  message: { conversation_id: string; sequence: number; pages: readonly number[] },
  content: readonly P[],
): P[] {
  let first = 0;
  return content.map((piece) => {
    if (!('text' in piece) || typeof piece.text !== 'string') return piece;
    const text = replace_message_pages(
      piece.text,
      (page, place, written) => {
        first = place + 1;
        if (!('html' in page) && !message.pages.includes(place)) return written;
        const href = conversationFileHref(
          message.conversation_id,
          page_file_id({ sequence: message.sequence, place }),
        );
        return `[${page.label.replace(/\.html?$/i, '') || 'Page'}.html](${href})`;
      },
      first,
    );
    return text === piece.text ? piece : { ...piece, text };
  });
}
