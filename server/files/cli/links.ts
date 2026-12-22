/** The addresses that a file link, and the page behind it, name. */
import { managed_href } from '../catalog/links.ts';

/** Only the path of an address is used. Every request goes to the caller's own Panels home. */
const HOME = 'http://home';
/** A served file as a path on the disk of the home or of a joined machine. */
const DISK_FILE =
  /^\/(?:.*?\/)?(?:data\/files|Panels\/[^/]+\/artifacts)\/((?:tickets|managers|chief)\/.+)$/;

/** The `/files/...` address that a link means, or null when Panels serves no such file. */
export function file_address(link: string): string | null {
  let path = link.trim();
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
function css_links(css: string): string[] {
  const links: string[] = [];
  for (const start of css.matchAll(/url\(|@import\s/gi)) {
    // An embedded picture can hold megabytes. A file name is short.
    const rest = css.slice(start.index + start[0].length, start.index + start[0].length + 2048);
    const value = /^\s*(?:"([^"]*)"|'([^']*)'|([^\s"'();]+)\s*\))/.exec(rest);
    if (value) links.push(value[1] ?? value[2] ?? value[3]!);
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

function html_links(html: string): string[] {
  const links: string[] = [];
  let at = 0;
  for (;;) {
    at = html.indexOf('<', at);
    if (at < 0) return links;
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
    at = tag.end;
    if (name !== 'link' || LOADED_LINK.test(tag.attributes.get('rel') ?? ''))
      for (const attribute of LOADS[name] ?? []) {
        const value = tag.attributes.get(attribute)?.replaceAll('&amp;', '&');
        if (value === undefined) continue;
        if (attribute !== 'srcset') links.push(value);
        else if (!/\bdata:/i.test(value))
          links.push(...value.split(',').map((item) => item.trim().split(/\s/)[0]!));
      }
    links.push(...css_links(tag.attributes.get('style') ?? ''));
    if (name !== 'style' && name !== 'script') continue;
    const close = new RegExp(`</${name}`, 'gi');
    close.lastIndex = at;
    const end = close.exec(html)?.index ?? html.length;
    if (name === 'style') links.push(...css_links(html.slice(at, end)));
    at = end;
  }
}
/** One pass over a tag. A quoted value can hold `>` and megabytes of an embedded picture. */
function read_attributes(html: string, from: number) {
  const attributes = new Map<string, string>();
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
    if (quote === '"' || quote === "'") {
      const end = html.indexOf(quote, at + 1);
      value = html.slice(at + 1, end < 0 ? html.length : end);
      at = end < 0 ? html.length : end + 1;
    } else {
      bare.lastIndex = at;
      value = bare.exec(html)?.[0] ?? '';
      at += value.length;
    }
    if (!attributes.has(key.toLowerCase())) attributes.set(key.toLowerCase(), value);
  }
  return { attributes, end: at };
}
