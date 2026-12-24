import type { ClientIdentity } from '../client_versions/contracts.ts';

const COPY = String.raw`/files/tickets/[^/\s()?]+/filed/[^/\s()?]+/[^/\s()?]+\.html?`;
const PAGE = new RegExp(String.raw`\]\((${COPY})\)`, 'gi');
/** The app opens the path and ignores the rest, which tells a converted image from a link. */
const CONVERTED = new RegExp(String.raw`\]\((${COPY})\?shown=(named|unnamed)\)`, 'gi');
const UNNAMED = 'HTML';

/**
 * The iPhone app shows an image line for HTML as a name that does nothing. It gets a link. Remove
 * this file when MINIMUM_SUPPORTED_BUILD reaches a build that shows the page.
 * The text is JSON, where a bracket inside a name has a backslash before it.
 */
export function pages_as_links(client: ClientIdentity | null | undefined, json: string): string {
  if (client?.kind !== 'ios' || !json.includes('/filed/')) return json;
  return change_links(json, PAGE, /(?<!\\)!\[/g, (name, [, address]) =>
    /(?<!\\)[[\]]|\\n/.test(name)
      ? null
      : `[${name || UNNAMED}](${address}?shown=${name ? 'named' : 'unnamed'})`,
  );
}

/** The same text on the way back, when a person edits a result on the iPhone. */
export function links_as_pages(client: ClientIdentity | null, text: string): string {
  if (client?.kind !== 'ios') return text;
  return change_links(
    text,
    CONVERTED,
    /(?<!\\)\[/g,
    (name, [, address, was]) =>
      `![${was === 'unnamed' && name === UNNAMED ? '' : name}](${address})`,
  );
}

/** Change each link from its last opening before the address. */
function change_links(
  text: string,
  link: RegExp,
  opening: RegExp,
  change: (name: string, found: RegExpExecArray) => string | null,
): string {
  const out: string[] = [];
  let from = 0;
  for (const found of text.matchAll(link)) {
    const before = text.slice(from, found.index);
    const opens = [...before.matchAll(opening)].at(-1);
    const changed = opens && change(before.slice(opens.index + opens[0].length), found);
    out.push(changed ? before.slice(0, opens.index) + changed : before + found[0]);
    from = found.index + found[0].length;
  }
  return out.join('') + text.slice(from);
}
