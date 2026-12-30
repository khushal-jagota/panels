/** The addresses that a file link, and the page behind it, name. */
import { managed_href } from '../catalog/managed_href.ts';

/** Only the path of an address is used. Every request goes to the caller's own Regular Staff home. */
const HOME = 'http://home';
/** A served file as a path on the disk of the home or of a joined machine. */
const DISK_FILE =
  /^\/(?:.*?\/)?(?:data\/files|Panels\/[^/]+\/artifacts)\/((?:tickets|managers|chief)\/.+)$/;

/** A file that a tool of a service gave. It names no other file. */
const SERVICE_FILE = /^\/files\/connections\/[0-9a-f]{32}(?:\.[a-z0-9]{1,16})?$/;

/** Whether a path on the disk stands in the folder of another agent than `own`, such as `managers/m_1/`. */
export const is_of_another = (path: string, own: string): boolean => {
  const name = DISK_FILE.exec(path)?.[1];
  return name !== undefined && !name.startsWith(own);
};

/** The `/files/...` address that a link means, or null when Regular Staff serves no such file. */
export function file_address(link: string): string | null {
  let path = link.trim();
  if (
    /^\/files\/memory\/(?:[\p{L}\p{N}_-]+\/)+[0-9a-f]{64}\.[a-z0-9]+$/u.test(path) ||
    SERVICE_FILE.test(path) ||
    /^\/api\/conversation\/conversations\/[a-zA-Z0-9_-]+\/files\/[a-zA-Z0-9_-]+$/.test(path)
  )
    return path;
  if (path.startsWith('file://')) {
    try {
      path = decodeURIComponent(path.slice('file://'.length));
    } catch {
      return null;
    }
  }
  const disk = DISK_FILE.exec(path);
  if (disk) path = '/files/' + disk[1]!.split('/').map(encodeURIComponent).join('/');
  return managed_href(path.replace(/^https?:\/\/[^/?#]+/i, ''), HOME);
}
/** The folder names and the file name of an address, below `/files/`. */
export function address_names(address: string): string[] {
  return address.split('/').slice(2).map(decodeURIComponent);
}
/** Everything below this prefix has the same owner as the page. */
function owner_prefix(address: string): string {
  return address
    .split('/')
    .slice(0, address.startsWith('/files/chief/') ? 3 : 4)
    .concat('')
    .join('/');
}
/** A link as the page writes it, with its address or the reason why it has none. */
export type PageReference =
  | { readonly link: string; readonly address: string }
  | { readonly link: string; readonly address: null; readonly reason: string };
/** The files that a page or a style sheet needs from its own server. Other sites are left out. */
export function page_references(address: string, source: string): PageReference[] {
  const links = /\.css$/i.test(address)
    ? css_links(source)
    : /\.html?$/i.test(address)
      ? html_links(source)
      : [];
  const found = new Map<string, PageReference>();
  for (const raw of links) {
    const link = raw.trim();
    // A scheme or `//` leaves this server. A `#` stays inside the page.
    if (!link || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2}|#)/i.test(link)) continue;
    let target: URL;
    try {
      target = new URL(link, HOME + address);
    } catch {
      continue;
    }
    // `new URL` resolves "..", so the prefix decides the owner.
    if (target.origin !== HOME || !target.pathname.startsWith(owner_prefix(address))) {
      found.set(link, { link, address: null, reason: "outside the folder of the page's owner" });
      continue;
    }
    const file = managed_href(target.pathname, HOME);
    found.set(
      link,
      file !== null
        ? { link, address: file }
        : {
            link,
            address: null,
            reason: target.pathname.endsWith('/')
              ? 'it names a folder, not a file'
              : 'Regular Staff does not serve this file',
          },
    );
  }
  return [...found.values()];
}
/** A link of a page or a style sheet, with its place in the source. */
interface PlacedLink {
  picture?: { at: number; attributes: Map<string, string> };
  readonly link: string;
  readonly start: number;
  readonly end: number;
}
const css_links = (css: string) => placed_css_links(css).map(({ link }) => link);
const html_links = (html: string) => placed_html_links(html).map(({ link }) => link);

/** Give each file that a page or a style sheet needs from its own owner another address. */
export async function replace_references(
  address: string,
  source: string,
  replace: (address: string) => Promise<string | null>,
  /** A link to a file that this page cannot have. */
  refuse: (link: string) => void = () => {},
  image?: (value: string, attributes: Map<string, string>) => string,
): Promise<string> {
  const css = /\.css$/i.test(address);
  const known = new Map<string, string>();
  for (const one of page_references(address, source))
    if (one.address === null) refuse(one.link);
    else known.set(one.link, one.address);
  const out: string[] = [];
  let from = 0;
  for (const placed of css ? placed_css_links(source) : placed_html_links(source)) {
    const target = known.get(placed.link.trim());
    const value = target ? await replace(target) : null;
    if (value === null || placed.start < from) continue;
    if (image && placed.picture && placed.picture.at >= from) {
      out.push(source.slice(from, placed.picture.at), image(value, placed.picture.attributes));
      from = placed.picture.at;
    }
    out.push(source.slice(from, placed.start), value + (/#.*$/.exec(placed.link)?.[0] ?? ''));
    from = placed.end;
  }
  return out.join('') + source.slice(from);
}
function placed_css_links(css: string, offset = 0): PlacedLink[] {
  const links: PlacedLink[] = [];
  for (const start of css.matchAll(/url\(|@import\s/gi)) {
    // An embedded picture can hold megabytes. A file name is short.
    const at = start.index + start[0].length;
    const value = /^\s*(?:"([^"]*)"|'([^']*)'|([^\s"'();]+)\s*\))/d.exec(css.slice(at, at + 2048));
    const place = value?.indices!.slice(1).find(Boolean);
    if (value && place)
      links.push({
        link: value[1] ?? value[2] ?? value[3]!,
        start: offset + at + place[0],
        end: offset + at + place[1],
      });
  }
  return links;
}
/** The attribute of each element that loads a file with the page. */
const LOADS: Record<string, readonly string[]> = {
  img: ['src', 'srcset'],
  source: ['src', 'srcset'],
  video: ['src', 'poster'],
  audio: ['src'],
  track: ['src'],
  script: ['src'],
  iframe: ['src'],
  embed: ['src'],
  input: ['src'],
  object: ['data'],
  image: ['href', 'xlink:href'],
  link: ['href'],
};
/** `<link>` also names pages that a browser does not load. */
const LOADED_LINK = /\b(?:stylesheet|icon|preload|modulepreload|apple-touch-icon|manifest)\b/i;

function placed_html_links(html: string): PlacedLink[] {
  const links: PlacedLink[] = [];
  let at = 0;
  for (;;) {
    at = html.indexOf('<', at);
    if (at < 0) return links.sort((a, b) => a.start - b.start);
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end < 0) return links;
      at = end + 3;
      continue;
    }
    const name = /^[a-z][a-z0-9]*/i.exec(html.slice(at + 1, at + 32))?.[0].toLowerCase();
    at += 1;
    if (!name) continue;
    const tag = read_attributes(html, at + name.length);
    const picture =
      name === 'img' ? { at: at + name.length, attributes: tag.attributes } : undefined;
    at = tag.end;
    if (name !== 'link' || LOADED_LINK.test(tag.attributes.get('rel') ?? ''))
      for (const attribute of LOADS[name] ?? []) {
        const found = tag.places.get(attribute);
        if (found === undefined) continue;
        const value = html.slice(found, found + tag.attributes.get(attribute)!.length);
        if (attribute !== 'srcset')
          links.push({
            picture,
            link: value.replaceAll('&amp;', '&'),
            start: found,
            end: found + value.length,
          });
        else if (!/\bdata:/i.test(value))
          for (const item of value.matchAll(/(?:^|,)\s*([^\s,]+)/g)) {
            const start = found + item.index + item[0].length - item[1]!.length;
            links.push({
              picture,
              link: item[1]!.replaceAll('&amp;', '&'),
              start,
              end: start + item[1]!.length,
            });
          }
      }
    links.push(
      ...placed_css_links(tag.attributes.get('style') ?? '', tag.places.get('style') ?? 0),
    );
    if (name !== 'style' && name !== 'script') continue;
    const close = new RegExp(`</${name}`, 'gi');
    close.lastIndex = at;
    const end = close.exec(html)?.index ?? html.length;
    if (name === 'style') links.push(...placed_css_links(html.slice(at, end), at));
    at = end;
  }
}
/** One pass over a tag. A quoted value can hold `>` and megabytes of an embedded picture. */
function read_attributes(html: string, from: number) {
  const attributes = new Map<string, string>();
  /** Where each value starts. */
  const places = new Map<string, number>();
  const name = /[^\s=>/"']+/y;
  const bare = /[^\s>"']+/y;
  let at = from;
  while (at < html.length && html[at] !== '>') {
    name.lastIndex = at;
    const key = name.exec(html)?.[0];
    if (key === undefined) {
      at += 1;
      continue;
    }
    at += key.length;
    while (/\s/.test(html[at] ?? '')) at += 1;
    if (html[at] !== '=') continue;
    at += 1;
    while (/\s/.test(html[at] ?? '')) at += 1;
    const quote = html[at];
    let value: string;
    const start = quote === '"' || quote === "'" ? at + 1 : at;
    if (quote === '"' || quote === "'") {
      const end = html.indexOf(quote, at + 1);
      value = html.slice(at + 1, end < 0 ? html.length : end);
      at = end < 0 ? html.length : end + 1;
    } else {
      bare.lastIndex = at;
      value = bare.exec(html)?.[0] ?? '';
      at += value.length;
    }
    if (attributes.has(key.toLowerCase())) continue;
    attributes.set(key.toLowerCase(), value);
    places.set(key.toLowerCase(), start);
  }
  return { attributes, places, end: at };
}
