/**
 * Live HTML in a message of an agent, in the order written. HTML that stands in the text and the
 * image line of an HTML file each make one page. The home keeps a copy of a page by its place, and
 * the web app draws it by its place, so both find the pages with this.
 */
import { image_line, map_content, page_name } from '../tickets/logic/proposal_parts/content.ts';
import { line_reference, split_message_lines } from './message_lines.ts';

/** The label is Markdown, as in an image line. */
export type MessagePage = { readonly label: string } & (
  { readonly html: string } | { readonly address: string }
);
export interface PlacedPage {
  readonly page: MessagePage;
  readonly place: number;
}
/** Names a page in its conversation. */
export interface MessagePageKey {
  readonly sequence: number;
  readonly place: number;
}
/** The kept copy of a page is a file of its conversation with this ID. */
export const page_file_id = ({ sequence, place }: MessagePageKey) => `page_${sequence}_${place}`;
export function page_of_file_id(stored_file_id: string): MessagePageKey | null {
  const found = /^page_(\d{1,15})_(\d{1,6})$/.exec(stored_file_id);
  return found && { sequence: Number(found[1]), place: Number(found[2]) };
}

/** An address below `/files/`, or the path of such a file on the disk of the home or a joined machine. */
const HTML_FILE =
  /^(?:file:\/\/)?(?:\/files|\/[^?#]*?(?:\/data\/files|\/Panels\/[^/]+\/artifacts))\/(?:tickets|managers|chief)\/[^?#]+\.html?(?:[?#]|$)/i;

export const may_hold_pages = (text: string) => /<[a-z!]|\.html?\b/i.test(text);

/** Split a message as `split_message_lines` does, with each page in its place. */
export function split_message_pages<Part extends object>(
  text: string,
  claim: (line: string, is_last: boolean) => Part | null,
  first_place = 0,
): (string | Part | PlacedPage)[] {
  if (!may_hold_pages(text)) return split_message_lines(text, claim);
  const written: string[] = [];
  // A new address each time, because a text can hold a fixed one.
  const address_of_written = `panels-written-page-${Math.random().toString(36).slice(2)}:`;
  const marked = map_content(text, {
    html: (html) => image_line(page_name(html), `${address_of_written}${written.push(html) - 1}`),
    file: () => null,
  });
  let place = first_place;
  const parts = split_message_lines<Part | PlacedPage>(marked, (line, is_last) => {
    const only = line.startsWith('![') ? line_reference(line) : null;
    if (!only) return claim(line, is_last);
    const { label, address } = only;
    if (address.startsWith(address_of_written))
      return {
        page: { label, html: written[Number(address.slice(address_of_written.length))]! },
        place: place++,
      };
    return HTML_FILE.test(address)
      ? { page: { label, address }, place: place++ }
      : claim(line, is_last);
  });
  // The two rules for a code block differ in rare texts, and HTML in one stays code.
  const in_code = new RegExp(
    `!\\[(?:\\\\.|[^\\\\\\]\\n]){0,240}\\]\\(${address_of_written}(\\d+)\\)`,
    'g',
  );
  return parts.map((part) =>
    typeof part === 'string' && part.includes(address_of_written)
      ? part.replace(in_code, (_, index: string) => written[Number(index)]!)
      : part,
  );
}

export const is_page = (part: string | object): part is PlacedPage =>
  typeof part === 'object' && 'page' in part && 'place' in part;

/** The pages of a message that has these texts. */
export function message_pages(texts: readonly string[]): MessagePage[] {
  const pages: MessagePage[] = [];
  for (const text of texts)
    for (const part of split_message_pages(text, () => null))
      if (is_page(part)) pages.push(part.page);
  return pages;
}

export const written_page = (page: MessagePage) =>
  'html' in page ? page.html : `![${page.label}](${page.address})`;

/** The message with other text in the place of each page. */
export function replace_message_pages(
  text: string,
  replace: (page: MessagePage, place: number, written: string) => string,
  first_place = 0,
): string {
  const parts = split_message_pages(text, () => null, first_place);
  if (!parts.some(is_page)) return text;
  return parts
    .map((part) =>
      typeof part === 'string'
        ? part
        : is_page(part)
          ? replace(part.page, part.place, written_page(part.page))
          : '',
    )
    .filter(Boolean)
    .join('\n\n');
}

/** What a short preview says: the words and the names of the pages, and no code. */
export function words_of_message(text: string): string {
  let unnamed = '';
  const words = replace_message_pages(text, (page) => {
    if (!page.label && 'html' in page) unnamed ||= visible_words(page.html);
    return page.label;
  });
  return words.trim() ? words : unnamed || (words === text ? text : 'HTML');
}
const visible_words = (html: string) =>
  html
    .replace(/<(script|style|title|template)\b[^]*?(?:<\/\1\s*>|$)|<!--[^]*?(?:-->|$)/gi, ' ')
    .replace(/<[^>]*(?:>|$)/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
