/** The files of its own Ticket that a proposal links to. */
import { managed_href, managed_target_path } from '../../../files/catalog/managed_href.ts';
import { markdown_hrefs } from '../../../files/catalog/links.ts';
import { FILED_FOLDER, filed_address } from './addresses.ts';

/** The path inside the Ticket folder, or null for any other link and for a copy that Regular Staff keeps. */
function own_file(ticket_id: string, reference: string): string | null {
  const folder = `/files/tickets/${ticket_id}/`;
  const address = reference
    .replaceAll('&amp;', '&')
    .replace(/^https?:\/\/[^/]+(?=\/files\/|\/#)/i, '')
    .replace(/^(\.\/)+/, '');
  try {
    const target = managed_href(
      address.startsWith('artifacts/') ? folder + address : address,
      'http://panels.local',
    );
    if (!target?.startsWith(folder)) return null;
    const path = managed_target_path(target);
    return path.startsWith(`${FILED_FOLDER}/`) ? null : path;
  } catch {
    return null;
  }
}
export function linked_files(ticket_id: string, text: string): string[] {
  const paths = new Set<string>();
  for (const href of markdown_hrefs(text)) {
    const path = own_file(ticket_id, href);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** An inline target, a reference target, an HTML attribute, or a whole address in the text. */
const TARGET =
  /(\]\([ \t]*<)([^>\n]+)(?=>)|(\]\([ \t]*)((?:[^\s()<]|\([^\s()]*\))+)|(^ {0,3}\[[^\]\n]+\]:[ \t]*<?)([^\s>]+)|(\b(?:href|src)=["'])([^"'\n]+)|()(https?:\/\/[^\s<>()\]]+)/gim;
/** Each link to one of these files opens its new address. A place inside the file stays. */
export function move_links(
  ticket_id: string,
  text: string,
  addresses: ReadonlyMap<string, string>,
): string {
  return text.replace(TARGET, (whole: string, ...groups: (string | undefined)[]) => {
    const at = [0, 2, 4, 6, 8].find((i) => groups[i] !== undefined)!;
    const target = groups[at + 1]!;
    const path = own_file(ticket_id, target);
    const address = path === null ? undefined : addresses.get(path);
    if (address === undefined) return whole;
    const in_markdown = address.replaceAll('(', '%28').replaceAll(')', '%29');
    // The address of a preview page holds the file, so its end is no place inside the file.
    const place = /#\/preview\b/.test(target) ? '' : (/[?#].*$/.exec(target)?.[0] ?? '');
    return groups[at]! + in_markdown + place;
  });
}

/** The text without its links to these files. A link keeps its words. A form that Markdown cannot
 *  drop, such as a bare address, gets one that opens nothing. */
export function drop_links(ticket_id: string, text: string, paths: readonly string[]): string {
  if (!paths.length) return text;
  const nothing = 'no-copy';
  return move_links(
    ticket_id,
    text,
    new Map(paths.map((path) => [path, filed_address(ticket_id, nothing, path)])),
  ).replace(
    new RegExp(
      String.raw`!?\[([^\[\]]*)\]\([ \t]*<?/files/tickets/${ticket_id}/${FILED_FOLDER}/${nothing}/[^)]*\)`,
      'g',
    ),
    '$1',
  );
}
