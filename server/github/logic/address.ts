import { path_has_dots } from '../../core/http/path_dots.ts';

export const ADDRESS_REFUSED =
  'GitHub can read this address in more than one way, so nothing was sent. Write the plain address, without `..`, `//` or `#`.';

/**
 * The path and query as GitHub reads them. Null when two readers can understand them in two ways.
 * The name of the action, the card and the request must all use this one text.
 */
export function plain_path(host: string, path: string): string | null {
  const before_query = path.split('?')[0]!;
  if (path.includes('#') || /%(?![0-9a-f]{2})/i.test(before_query) || path_has_dots(before_query))
    return null;
  let url: URL;
  try {
    url = new URL(`https://${host}${path}`);
  } catch {
    return null;
  }
  if (url.host !== host) return null;
  const name = url.pathname.replace(/%([0-9a-f]{2})/gi, (encoded, code: string) => {
    const letter = String.fromCharCode(Number.parseInt(code, 16));
    return /[\w.~-]/.test(letter) ? letter : encoded;
  });
  if (name.includes('//') || /%(?:25)+(?:2e|2f|5c)/i.test(name)) return null;
  // A slash belongs in the name of a branch or a label, and never in the name of a repository.
  if (/%(?:2f|5c)/i.test(name.split('/').slice(0, 4).join('/'))) return null;
  return name + url.search;
}
