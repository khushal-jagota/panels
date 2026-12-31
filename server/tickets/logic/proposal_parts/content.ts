/**
 * What a text holds beside its words: HTML, pictures, films and charts. Code, Markdown between tags
 * and a sentence about a tag stay text. The command, the home and the web app read a text with
 * this. The time grows with the length of the text.
 */
import { fileOpening } from '../../../shared/fileTypes.ts';

const SHOWN = new Map([
  ['html', 'HTML'],
  ['image', 'a picture'],
  ['video', 'a film'],
]);
/** What an image line of this file shows in a proposal, or null for a file that only opens. */
export const shown_kind = (path: string): string | null => SHOWN.get(fileOpening(path)) ?? null;
/** HTML has a tag. A name of a file has none. */
export const is_html = (text: string) => /<[a-z!]/i.test(text);

/** A placeholder such as `<ticket-id>` is not in this list. */
const ELEMENTS = new Set(
  (
    'a abbr address area article aside audio b base blockquote body br button canvas caption center ' +
    'cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset ' +
    'figcaption figure font footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img ' +
    'input ins kbd label legend li link main map mark menu meta meter nav noscript object ol ' +
    'optgroup option output p param picture pre progress q s samp script search section select small ' +
    'source span strong style sub summary sup svg table tbody td template textarea tfoot th thead ' +
    'time title tr track u ul var video wbr'
  ).split(' '),
);
/** What stands in these is not Markdown and holds no tags that count. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'pre', 'code']);
const VOID = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);
/** Alone these show nothing, so a text that only holds them stays text. */
const SHOWS_NOTHING = new Set(
  '!-- !doctype area base br col head hr link meta param source style title track wbr'.split(' '),
);
/** A text with one of these is HTML, also with a line that looks like Markdown. */
const CODED = new Set(['!doctype', 'html', 'script', 'style']);

interface Tag {
  readonly name: string;
  readonly start: number;
  /** After the tag, or after the whole element when nothing in it counts. */
  end: number;
  /** `<select> is broken on Safari.` */
  readonly in_sentence: boolean;
  /** The place of its closing tag in the list. Its own place when it needs none, -1 without one. */
  closed_at: number;
}
/** A line, with the lines that a tag, a comment or a script in it reaches over. */
interface Line {
  readonly start: number;
  readonly end: number;
  readonly next: number;
  readonly in_fence: boolean;
  readonly opens_chart: boolean;
  readonly first_tag: number;
  readonly after_tags: number;
  /** How many lines with Markdown and how many tags with code the text has up to here. */
  readonly markdown: number;
  readonly coded: number;
}

const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;
const NAME = String.raw`!\[((?:\\.|\[(?:\\.|[^[\]\\\n])*\]|!(?!\[)|[^[\]\\\n!])*)\]`;
const REFERENCE = String.raw`(<[^<>\n]+>|(?:\\.|\((?:\\.|[^\s()<>\\])*\)|[^\s()<>\\])+)`;
const TITLE = String.raw`(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^()\\\n])*\))`;
const IMAGE = new RegExp(String.raw`${NAME}\(([ \t]*)${REFERENCE}(?:[ \t]+${TITLE})?[ \t]*\)`, 'y');
/** `![Name][label]`, with `[label]: artifacts/name.png` on a line of its own. */
const LABELED_IMAGE = new RegExp(String.raw`${NAME}(?:\[([^[\]\n]*)\])?`, 'y');
const DEFINITION = new RegExp(
  String.raw`^ {0,3}\[((?:\\.|[^[\]\\\n])+)\]:[ \t]*${REFERENCE}(?:[ \t]+${TITLE})?[ \t]*$`,
  'gm',
);
const label_key = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
const plain_reference = (written: string) =>
  written.replace(/^<|>$/g, '').replace(/\\([!-/:-@[-`{-~])/g, '$1');
/** A picture, film or page in the text, and the place of its reference. */
interface Image {
  readonly start: number;
  readonly end: number;
  readonly name: string;
  readonly reference: string;
  /** The reference stands in a definition, so a new one goes behind the name in brackets. */
  readonly by_label: boolean;
}
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const LIST_ITEM = /^( *(?:[-*+]|\d{1,9}[.)]))( +|$)/;
/** A list, a heading, a quotation, a link, bold text. */
const MARKDOWN = /^(?:#{1,6}|[-*+>]|\d{1,9}[.)])[ \t]+\S|\]\(\s*[^\s)]|\*\*[^\s*][^*]*\*\*/;
const TABLE_RULE = /^[\s|:-]*$/;
const has_markdown = (line: string) =>
  MARKDOWN.test(line) || (TABLE_RULE.test(line) && line.includes('|') && line.includes('-'));

/** One pass over the text. */
function read_lines(text: string): { lines: Line[]; tags: Tag[]; images: Image[] } {
  const lines: Line[] = [];
  const tags: Tag[] = [];
  const images: Image[] = [];
  const open: number[] = [];
  const open_names = new Map<string, number>();
  /** Searches that found nothing up to a place. */
  const absent = new Map<string, number>();
  /** The end of the tag, by each quote that a search met outside a value. */
  const known_ends = new Map<number, number>();
  let markdown = 0;
  let coded = 0;
  let fence: string | null = null;
  let after_empty = true;
  /** Where the content of each open list item starts. */
  const items: number[] = [];
  /** An indented line is code here, and not the rest of a paragraph. */
  let can_be_code = true;
  /** The end of inline code that reaches over lines. */
  let code_until = 0;
  let definitions: Map<string, string> | null = null;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const physical_end = newline < 0 ? text.length : newline;
    const first_tag = tags.length;
    const line = text.slice(start, physical_end);
    const mark = FENCE.exec(line);
    const opens = !!mark && !(mark[1]![0] === '`' && mark[2]!.includes('`'));
    let end = physical_end;
    const in_fence = fence !== null || opens;
    const opens_chart =
      fence === null && opens && /^(?:regular-staff|panels)-chart$/.test(mark[2]!.trim());
    if (in_fence) {
      if (fence === null) fence = mark![1]!;
      else if (mark?.[1]!.startsWith(fence) && !mark[2]!.trim()) fence = null;
      markdown += 1;
      after_empty = false;
      can_be_code = true;
    } else {
      const is_empty = !line.trim();
      const spaced = line.slice(0, 200).replaceAll('\t', '    ');
      const indent = spaced.search(/\S|$/);
      const item = LIST_ITEM.exec(spaced);
      if (!is_empty && (can_be_code || item)) while (indent < (items.at(-1) ?? 0)) items.pop();
      const is_code: boolean = can_be_code && !is_empty && indent >= (items.at(-1) ?? 0) + 4;
      if (item && !is_code)
        items.push(item[1]!.length + (item[2]!.length < 5 ? item[2]!.length || 1 : 1));
      can_be_code = is_empty || is_code || HEADING.test(line);
      const read = read_line(start, physical_end, is_code);
      end = read.end;
      // A Markdown paragraph starts after an empty line. In HTML a backtick is only a character.
      const prose: boolean = after_empty && /^ {0,3}[^\s<]/.test(read.words);
      if (has_markdown(read.words) || read.tag_in_code || (prose && read.has_code)) markdown += 1;
      after_empty = prose || !read.words.trim();
    }
    const next = Math.min(end + 1, text.length);
    lines.push({
      start,
      end,
      next,
      in_fence,
      opens_chart,
      first_tag,
      after_tags: tags.length,
      markdown,
      coded,
    });
    start = next;
  }
  return { lines, tags, images };

  function read_line(start: number, physical_end: number, is_code: boolean) {
    const part = /\n|`+|!\[|<!--|<!doctype(?=\s)|<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])/gi;
    part.lastIndex = start;
    let words = '';
    let from = start;
    let line_end = physical_end;
    let only_tags = true;
    let has_code = false;
    let tag_in_code = false;
    const pass = (found: number, end: number) => {
      const passed = text.slice(from, found);
      only_tags &&= !passed.trim();
      words += passed + '<';
      from = part.lastIndex = end;
      if (end > line_end) {
        const newline = text.indexOf('\n', end);
        line_end = newline < 0 ? text.length : newline;
      }
    };
    for (let found = part.exec(text); found; found = part.exec(text)) {
      const at = found.index;
      if (found[0] === '\n') break;
      if (found[0] === '![') {
        const image = is_code || at < code_until || text[at - 1] === '\\' ? null : read_image(at);
        if (!image) continue;
        part.lastIndex = image.after;
        images.push(image);
        continue;
      }
      if (found[0][0] === '`') {
        if (at < code_until || text[at - 1] === '\\') continue;
        const end = code_end(found[0].length, part.lastIndex);
        // A heading ends with its line.
        if (end > line_end && !HEADING.test(text.slice(start, start + 9))) code_until = end;
        if (end < 0 || end > line_end) continue;
        has_code = true;
        tag_in_code ||= /<\/?[a-z]/i.test(text.slice(at, end));
        pass(at, end);
        continue;
      }
      if (found[0] === '<!--') {
        const end = place_of('-->', /-->/g, at + 4);
        if (end < 0) continue;
        pass(at, end);
        tags.push({ name: '!--', start: at, end, in_sentence: false, closed_at: tags.length });
        continue;
      }
      const name = found[2]?.toLowerCase() ?? '!doctype';
      const known = name === '!doctype' || ELEMENTS.has(name);
      const end = tag_end(part.lastIndex, line_end);
      if (end < 0 || (!known && end > line_end)) continue;
      pass(at, end);
      if (!known) continue;
      if (found[1]) {
        if (open_names.get(name)) {
          for (;;) {
            const last = open.pop()!;
            const last_name = tags[last]!.name;
            open_names.set(last_name, open_names.get(last_name)! - 1);
            if (last_name !== name) continue;
            tags[last]!.closed_at = tags.length;
            break;
          }
        }
        tags.push({ name: '/', start: at, end, in_sentence: false, closed_at: tags.length });
        continue;
      }
      const in_sentence =
        (name === '!doctype' || end === at + name.length + 2) &&
        /^ [a-z]/.test(text.slice(end, end + 2)) &&
        text[line_end - 1] !== '>';
      const tag: Tag = { name, start: at, end, in_sentence, closed_at: -1 };
      const place = tags.push(tag) - 1;
      if (CODED.has(name) && !in_sentence) coded += 1;
      if (VOID.has(name) || name === '!doctype' || text[end - 2] === '/') {
        tag.closed_at = place;
        continue;
      }
      if (RAW.has(name) && only_tags && !in_sentence) {
        const close = place_of(name, new RegExp(`</${name}\\s*>`, 'gi'), end);
        if (close >= 0) {
          tag.end = close;
          tag.closed_at = place;
          pass(end, close);
          continue;
        }
      }
      open.push(place);
      open_names.set(name, (open_names.get(name) ?? 0) + 1);
    }
    return { end: line_end, words: words + text.slice(from, line_end), has_code, tag_in_code };
  }
  function read_image(at: number): (Image & { readonly after: number }) | null {
    IMAGE.lastIndex = LABELED_IMAGE.lastIndex = at;
    const image = IMAGE.exec(text);
    if (image) {
      const [whole, name, space, reference] = image as unknown as [string, string, string, string];
      const start = at + name.length + 4 + space.length;
      return {
        start,
        end: start + reference.length,
        name,
        reference: plain_reference(reference),
        by_label: false,
        after: at + whole.length,
      };
    }
    const labeled = LABELED_IMAGE.exec(text);
    if (!labeled) return null;
    if (!definitions) {
      definitions = new Map();
      for (const [, label, reference] of text.matchAll(DEFINITION))
        if (!definitions.has(label_key(label!)))
          definitions.set(label_key(label!), plain_reference(reference!));
    }
    const name = labeled[1]!;
    const reference = definitions.get(label_key(labeled[2] || name));
    const after = at + labeled[0].length;
    if (reference === undefined) return null;
    return { start: at + name.length + 3, end: after, name, reference, by_label: true, after };
  }
  /** After the next match, or -1. The text is searched to its end only once for each key. */
  function place_of(key: string, pattern: RegExp, from: number): number {
    if (absent.has(key)) return -1;
    pattern.lastIndex = from;
    if (pattern.exec(text)) return pattern.lastIndex;
    absent.set(key, text.length);
    return -1;
  }
  /** After the `>` of a tag, or -1. A quoted value can hold `>` and megabytes of a picture. */
  function tag_end(from: number, line_end: number): number {
    const part = /["'<>]/g;
    part.lastIndex = from;
    const quotes: number[] = [];
    let end = -1;
    for (let found = part.exec(text); found && found[0] !== '<'; found = part.exec(text)) {
      if (found[0] === '>') {
        end = part.lastIndex;
        break;
      }
      const known = known_ends.get(found.index);
      if (known !== undefined) {
        end = known;
        break;
      }
      quotes.push(found.index);
      // An apostrophe opens a value only after `=`.
      if (!/=\s*$/.test(text.slice(Math.max(from, found.index - 8), found.index))) continue;
      const close = text.indexOf(found[0], part.lastIndex);
      if (close < 0) break;
      part.lastIndex = close + 1;
    }
    // The pass goes on after a tag that ends on its line, and meets its quotes no more.
    if (end < 0 || end > line_end) for (const quote of quotes) known_ends.set(quote, end);
    return end;
  }
  /** After the backticks that close inline code in the same paragraph, or -1. */
  function code_end(length: number, from: number): number {
    const key = '`'.repeat(Math.min(length, 4));
    if (length > 3 || (absent.get(key) ?? 0) > from) return -1;
    const ticks = /`+|\n(?=[ \t]*(?:\n|[-*+][ \t]|\d+[.)][ \t]|[#>|<]|`{3}|~{3}))/g;
    ticks.lastIndex = from;
    let found = ticks.exec(text);
    for (; found && found[0] !== '\n'; found = ticks.exec(text))
      if (found[0].length === length) return ticks.lastIndex;
    absent.set(key, found?.index ?? text.length);
    return -1;
  }
}
/** Elements that close, from the start of a line to the end of a line. */
interface Piece {
  readonly first: number;
  readonly last: number;
  readonly is_html: boolean;
  readonly shows: boolean;
}
/** The pieces from this line on that have only empty lines between them. */
function read_pieces(
  text: string,
  lines: Line[],
  tags: Tag[],
  from: number,
  /** Tags from which another start already met one that never closes. */
  failed: Set<number>,
): Piece[] {
  const pieces: Piece[] = [];
  /** Pieces without an empty line between them. Code in one makes all of them HTML. */
  let block: Piece[] = [];
  let block_coded = false;
  const end_block = () => {
    for (const piece of block) pieces.push(block_coded ? { ...piece, is_html: true } : piece);
    block = [];
    block_coded = false;
  };
  for (let at = from; at < lines.length;) {
    const line = lines[at]!;
    if (!line.in_fence && !text.slice(line.start, line.end).trim()) {
      end_block();
      at += 1;
      continue;
    }
    const piece = starts_html(text, line, tags) ? read_piece(at) : null;
    if (!piece) break;
    block.push(piece);
    at = piece.last + 1;
  }
  end_block();
  return pieces;

  function read_piece(first: number): Piece | null {
    const { start, first_tag } = lines[first]!;
    const before = first ? lines[first - 1]! : { markdown: 0, coded: 0 };
    const whole_page = tags[first_tag]!.name === '!doctype';
    const passed: number[] = [];
    const fail = () => {
      for (const place of passed) failed.add(place);
      return null;
    };
    let last = first;
    let from_text = start;
    let words = false;
    let shows = false;
    for (let at = first_tag; at < lines[last]!.after_tags;) {
      if (failed.has(at)) return fail();
      const tag = tags[at]!;
      passed.push(at);
      words ||= has_words(text.slice(from_text, tag.start));
      shows ||= tag.name !== '/' && !SHOWS_NOTHING.has(tag.name);
      if (tag.closed_at < 0) {
        if (!whole_page && !block_whole_page()) return fail();
        // A whole page can leave out its last closing tags.
        block_coded = true;
        return { first, last: lines.length - 1, is_html: true, shows: true };
      }
      from_text = tags[tag.closed_at]!.end;
      at = tag.closed_at + 1;
      last = line_at(lines, from_text, last);
    }
    const end = lines[last]!;
    words ||= has_words(text.slice(from_text, end.end));
    block_coded ||= end.coded > before.coded;
    return { first, last, is_html: !words && end.markdown === before.markdown, shows };
  }
  function block_whole_page() {
    return block.length > 0 && tags[lines[block[0]!.first]!.first_tag]!.name === '!doctype';
  }
}
/** The line that holds this place, at or after another one. */
function line_at(lines: Line[], place: number, from: number): number {
  if (place <= lines[from]!.end) return from;
  let last = lines.length - 1;
  while (from < last) {
    const middle = (from + last) >> 1;
    if (lines[middle]!.end < place) from = middle + 1;
    else last = middle;
  }
  return from;
}
const has_words = (text: string) => /[\p{L}\p{N}]/u.test(text.replace(/&#?\w{1,10};/g, ''));
function starts_html(text: string, line: Line, tags: Tag[]): boolean {
  const tag = line.first_tag < line.after_tags ? tags[line.first_tag]! : null;
  return (
    !!tag &&
    !line.in_fence &&
    tag.name !== '/' &&
    !tag.in_sentence &&
    tag.start - line.start <= 3 &&
    !text.slice(line.start, tag.start).trim()
  );
}

/**
 * Give the HTML in a text another text, and each picture, film and page another reference.
 * Everything else stays as it is, to the letter. HTML pieces with only empty lines between them
 * are one page.
 */
export function map_content(
  text: string,
  change: {
    html: (html: string) => string;
    /** Null leaves the reference as it is. */
    file: (reference: string, name: string) => string | null;
    chart?: () => void;
  },
): string {
  const { lines, tags, images } = read_lines(text);
  const failed = new Set<number>();
  const out: string[] = [];
  let next_image = 0;
  const keep = (first: number, last: number) => {
    if (first > last) return;
    let from = lines[first]!.start;
    const { end: words_end, next: end } = lines[last]!;
    if (change.chart)
      for (const { opens_chart } of lines.slice(first, last + 1)) if (opens_chart) change.chart();
    // The images before this place stand in HTML.
    while (images[next_image] && images[next_image]!.start < from) next_image += 1;
    for (let image; (image = images[next_image]) && image.start <= words_end; next_image += 1) {
      const to = change.file(image.reference, image.name);
      if (to === null) continue;
      const written = /[\s()<>]/.test(to) ? `<${to}>` : to;
      out.push(text.slice(from, image.start), image.by_label ? `(${written})` : written);
      from = image.end;
    }
    out.push(text.slice(from, end));
  };
  for (let at = 0; at < lines.length;) {
    const pieces = starts_html(text, lines[at]!, tags)
      ? read_pieces(text, lines, tags, at, failed)
      : [];
    if (!pieces.length) {
      keep(at, at);
      at += 1;
      continue;
    }
    for (let from = 0; from < pieces.length;) {
      let after = from + 1;
      while (after < pieces.length && pieces[after]!.is_html === pieces[from]!.is_html) after += 1;
      const run = pieces.slice(from, after);
      const last = run.at(-1)!.last;
      keep(at, run[0]!.first - 1);
      if (run[0]!.is_html && run.some((piece) => piece.shows)) {
        const { end, next } = lines[last]!;
        out.push(change.html(text.slice(lines[run[0]!.first]!.start, end)), text.slice(end, next));
      } else keep(run[0]!.first, last);
      at = last + 1;
      from = after;
    }
  }
  return out.join('');
}

/**
 * Where HTML starts that is not complete, in a text that still arrives. HTML that ends the text can
 * go on, because pieces with only empty lines between them are one page. Without any, the length.
 */
export function open_html_start(text: string): number {
  const { lines, tags } = read_lines(text);
  const failed = new Set<number>();
  const last_line = lines.at(-1)?.start ?? 0;
  const empty = lines.findLast(
    ({ start, end, next }) => next > end && !text.slice(start, end).trim(),
  );
  const settled = Math.max(text.lastIndexOf('>'), empty?.start ?? -1);
  /** A tag that has no end yet is no tag for `read_lines`. Its attributes can stand on more lines. */
  const is_open_tag = (start: number) =>
    start > settled &&
    (start === last_line ? /^ {0,3}</ : /^ {0,3}<[a-z!/]/i).test(text.slice(start, start + 5));
  for (let at = 0; at < lines.length;) {
    const line = lines[at]!;
    if (!line.in_fence && is_open_tag(line.start)) return line.start;
    if (!starts_html(text, line, tags)) {
      at += 1;
      continue;
    }
    const last = read_pieces(text, lines, tags, at, failed).at(-1)?.last ?? at - 1;
    let next = last + 1;
    while (next < lines.length && !text.slice(lines[next]!.start, lines[next]!.end).trim())
      next += 1;
    if (next >= lines.length) return line.start;
    const after = lines[next]!;
    const arrives = is_open_tag(after.start);
    const is_open =
      starts_html(text, after, tags) &&
      tags.slice(after.first_tag, after.after_tags).some((tag) => tag.closed_at < 0);
    if (arrives || is_open) return line.start;
    at = Math.max(next, at + 1);
  }
  return text.length;
}

/** The name of a page for its image line, or nothing. */
export function page_name(html: string): string {
  const title = /<title[^<>]*>([^<]*)<\/title/i.exec(html)?.[1] ?? '';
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

/** False for a text of words alone, whatever its shape. */
export function holds_content(text: string): boolean {
  let holds = false;
  const found = () => ((holds = true), '');
  map_content(text, { html: found, file: found });
  return holds;
}
/** Everything in a text that is not words or a link, with what to do. */
export function not_words(text: string): string[] {
  const problems: string[] = [];
  map_content(text, {
    html(html) {
      const start = html.replace(/\s+/g, ' ').slice(0, 60);
      problems.push(
        `holds HTML: ${start}${start.length < html.length ? '…' : ''} Write it in words, or save it in artifacts/ and link to it: [Name](artifacts/page.html).`,
      );
      return html;
    },
    file(reference, name) {
      problems.push(
        `holds ${shown_kind(reference) ?? 'a picture'}: ${image_line(name, reference)} Write it in words, or link to it: [${name || 'Name'}](${reference}).`,
      );
      return null;
    },
    chart: () => void problems.push('holds a chart. Write it in words.'),
  });
  return problems;
}
