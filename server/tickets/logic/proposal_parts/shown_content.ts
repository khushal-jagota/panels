/**
 * What a free text proposal shows beside its words: HTML that stands in the text, and files on an
 * image line of their own. Code stays code. The command and the home both read a text with this.
 */

/** HTML that can start a piece. A placeholder such as `<ticket-id>` is not in this list. */
const STARTS = new Set(
  (
    'a abbr address article aside audio b blockquote body button canvas caption center cite code col ' +
    'colgroup data datalist dd del details dfn dialog div dl dt em fieldset figcaption figure font ' +
    'footer form h1 h2 h3 h4 h5 h6 head header hgroup html i iframe img input ins kbd label legend li ' +
    'link main map mark menu meta meter nav object ol optgroup option output p picture pre progress q ' +
    's samp search section select small span strong style sub summary sup svg table tbody td template ' +
    'textarea tfoot th thead time title tr u ul var video script noscript'
  ).split(' '),
);
/** These hold text only. A `<` in them starts nothing. */
const RAW = new Set(['script', 'style', 'textarea', 'title']);
const VOID = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);
/** Alone these show nothing, so a text that only holds them stays text. */
const SHOWS_NOTHING = new Set(['br', 'head', 'hr', 'link', 'meta', 'style', 'title', 'wbr']);

interface HtmlRun {
  readonly end: number;
  readonly shows: boolean;
}
/** From a line that starts with a tag to the end of the line that closes it, or null. */
function html_run(text: string, from: number): HtmlRun | null {
  const open: string[] = [];
  const tag = /<!--|<!doctype\b|<(\/?)([a-z][a-z0-9:-]*)|\n/gi;
  tag.lastIndex = from;
  let shows = false;
  let whole_page = false;
  for (let found = tag.exec(text); found; found = tag.exec(text)) {
    if (found[0] === '\n') {
      if (!open.length) return { end: found.index, shows };
      continue;
    }
    if (found[0] === '<!--') {
      const end = text.indexOf('-->', tag.lastIndex);
      if (end < 0) return null;
      tag.lastIndex = end + 3;
      continue;
    }
    const name = found[2]?.toLowerCase();
    const end = tag_end(text, tag.lastIndex);
    if (end < 0) return null;
    tag.lastIndex = end;
    if (name === undefined) {
      // A whole page can leave out its last closing tags.
      whole_page = true;
      continue;
    }
    if (found[1]) {
      const at = open.lastIndexOf(name);
      if (at >= 0) open.length = at;
      continue;
    }
    if (!SHOWS_NOTHING.has(name)) shows = true;
    if (VOID.has(name) || text[end - 2] === '/') continue;
    if (RAW.has(name)) {
      const close = new RegExp(`</${name}[^>]*>`, 'gi');
      close.lastIndex = end;
      if (!close.exec(text)) return null;
      tag.lastIndex = close.lastIndex;
      continue;
    }
    if (open.at(-1) === name && /^(?:p|li|option|t[dhr]|d[dt])$/.test(name)) open.pop();
    open.push(name);
  }
  return !open.length || whole_page ? { end: text.length, shows } : null;
}
/** Just after the `>` of a tag. A quoted value can hold `>` and megabytes of a picture. */
function tag_end(text: string, from: number): number {
  const part = /["'>]/g;
  part.lastIndex = from;
  for (let found = part.exec(text); found; found = part.exec(text)) {
    if (found[0] === '>') return part.lastIndex;
    // An apostrophe opens a value only after `=`.
    if (!/=\s*$/.test(text.slice(Math.max(from, found.index - 8), found.index))) continue;
    const end = text.indexOf(found[0], part.lastIndex);
    if (end < 0) return -1;
    part.lastIndex = end + 1;
  }
  return -1;
}

const HTML_START = /^ {0,3}<(?:!--|!doctype\s+html\b|([a-z][a-z0-9]*)(?=[\s/>]))/i;
const starts_html = (line: string) => {
  const found = HTML_START.exec(line);
  return (
    !!found && (!found[1] || STARTS.has(found[1].toLowerCase()) || VOID.has(found[1].toLowerCase()))
  );
};
const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;
const IMAGE_LINE =
  /^( {0,3})!\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^<>]+)>|([^\s()<>]+))(?:\s+"[^"]*")?\s*\)\s*$/;

/**
 * Give each piece of shown content another text. Everything else stays as it is, to the letter.
 * HTML pieces with only empty lines between them are one page.
 */
export function map_shown_content(
  text: string,
  change: {
    html: (html: string) => string;
    file: (reference: string, name: string, line: string) => string;
  },
): string {
  const out: string[] = [];
  let fence: string | null = null;
  let at = 0;
  while (at < text.length) {
    const newline = text.indexOf('\n', at);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(at, end);
    const next = newline < 0 ? end : end + 1;
    const mark = FENCE.exec(line);
    if (fence !== null) {
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = null;
    } else if (mark && !(mark[1]![0] === '`' && mark[2]!.includes('`'))) fence = mark[1]!;
    else if (starts_html(line)) {
      const run = joined_run(text, at);
      if (run?.shows) {
        out.push(change.html(text.slice(at, run.end)));
        at = run.end;
        continue;
      }
    } else {
      const image = IMAGE_LINE.exec(line);
      if (image) {
        out.push(change.file(image[3] ?? image[4]!, image[2]!, line), text.slice(end, next));
        at = next;
        continue;
      }
    }
    out.push(text.slice(at, next));
    at = next;
  }
  return out.join('');
}
function joined_run(text: string, from: number): HtmlRun | null {
  let run = html_run(text, from);
  while (run) {
    const rest = /\s*\n(?=([^\n]*))/y;
    rest.lastIndex = run.end;
    const gap = rest.exec(text);
    if (!gap || !starts_html(gap[1]!)) return run;
    const more = html_run(text, rest.lastIndex);
    if (!more) return run;
    run = { end: more.end, shows: run.shows || more.shows };
  }
  return run;
}

/** The name of a page for its image line, or nothing. */
export function page_name(html: string): string {
  const title = /<title[^>]*>([^<]*)<\/title/i.exec(html)?.[1] ?? '';
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return title
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => named[name]!)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[\\[\]<>`*_!&]/g, '\\$&');
}
export const image_line = (name: string, reference: string) => `![${name}](${reference})`;
/** The name of a file that holds the whole text. Machine code carries no long text in a command. */
export const LONG_TEXT = '=text';
/** An image line shows these files in the proposal. Any other file on one stays a link. */
export const is_shown_file = (path: string) =>
  /\.(?:html?|png|jpe?g|gif|webp|avif|svg|mp4|mov|webm|m4v|ogv)$/i.test(path);
