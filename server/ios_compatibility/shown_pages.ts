import type { ClientIdentity } from '../client_versions/contracts.ts';

const PAGE_LINK = /\]\((\/files\/tickets\/[^/\s()]+\/filed\/[^/\s()]+\/[^/\s()]+\.html?)\)/gi;

/**
 * The iPhone app shows an image line for HTML as a name that does nothing. It gets a link. Remove
 * this file when MINIMUM_SUPPORTED_BUILD reaches a build that shows the page.
 * The text is JSON, where a bracket inside a name has a backslash before it.
 */
export function pages_as_links(client: ClientIdentity | null | undefined, json: string): string {
  if (client?.kind !== 'ios' || !json.includes('/filed/')) return json;
  let out = '';
  let from = 0;
  for (const found of json.matchAll(PAGE_LINK)) {
    const start = json.lastIndexOf('![', found.index);
    if (start < from || /(?<!\\)\]|\\n/.test(json.slice(start + 2, found.index))) continue;
    const name = json.slice(start + 2, found.index);
    const end = found.index + found[0].length;
    out += `${json.slice(from, start)}[${name || UNNAMED}${json.slice(found.index, end)}`;
    from = end;
  }
  return out + json.slice(from);
}
const UNNAMED = 'HTML';

/** The same lines on the way back, when a person edits a result on the iPhone. */
export function links_as_pages(client: ClientIdentity | null, text: string): string {
  if (client?.kind !== 'ios') return text;
  return text.replace(
    /^( {0,3})\[((?:\\.|[^\]\\])*)(\]\(\/files\/tickets\/[^/\s()]+\/filed\/[^/\s()]+\/[^/\s()]+\.html?\))$/gim,
    (_, indent: string, name: string, address: string) =>
      `${indent}![${name === UNNAMED ? '' : name}${address}`,
  );
}
