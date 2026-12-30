/**
 * Single-pass linear HTML and XML caption parser for fetched pages.
 * Advances a single cursor from start to end without backtracking across tags.
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  copy: '©',
};

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'tr',
  'blockquote',
  'pre',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'dt',
  'dd',
  'br',
  'hr',
]);

const SKIP_CONTAINER_TAGS = new Set(['svg', 'noscript', 'template', 'iframe']);

export function decode_html_entities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{1,12}));/gi,
    (match, dec, hex, name) => {
      if (dec) {
        const code = Number(dec);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (hex) {
        const code = parseInt(hex, 16);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      const lower = String(name).toLowerCase();
      return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower]! : match;
    },
  );
}

function is_ascii_alpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function is_tag_name_char(code: number): boolean {
  return (
    is_ascii_alpha(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

function is_ws(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

interface ParsedTag {
  readonly name: string;
  readonly closing: boolean;
  readonly self_closing: boolean;
  readonly end: number;
  readonly attrs: ReadonlyMap<string, string>;
}

const EMPTY_ATTRS: ReadonlyMap<string, string> = new Map();

/** Parses one tag starting at `start` (where `src[start] === '<'`), or returns null if not a tag. */
function parse_tag(src: string, start: number, collect_attrs: boolean): ParsedTag | null {
  const len = src.length;
  let i = start + 1;
  if (i >= len) return null;

  let closing = false;
  if (src.charCodeAt(i) === 47) {
    // '/'
    closing = true;
    i++;
  }
  if (i >= len || !is_ascii_alpha(src.charCodeAt(i))) return null;

  const name_start = i;
  while (i < len && is_tag_name_char(src.charCodeAt(i))) i++;
  const name = src.slice(name_start, i).toLowerCase();

  const attrs = collect_attrs ? new Map<string, string>() : EMPTY_ATTRS;
  let self_closing = false;

  while (i < len) {
    while (i < len && is_ws(src.charCodeAt(i))) i++;
    if (i >= len) return { name, closing, self_closing, end: len, attrs };
    const ch = src.charCodeAt(i);
    if (ch === 62) {
      // '>'
      return { name, closing, self_closing, end: i + 1, attrs };
    }
    if (ch === 47) {
      // '/'
      self_closing = true;
      i++;
      continue;
    }
    // Attribute name
    const attr_start = i;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (is_ws(c) || c === 61 || c === 62 || c === 47) break;
      i++;
    }
    const attr_name = collect_attrs ? src.slice(attr_start, i).toLowerCase() : '';
    while (i < len && is_ws(src.charCodeAt(i))) i++;
    let attr_val = '';
    if (i < len && src.charCodeAt(i) === 61) {
      // '='
      i++;
      while (i < len && is_ws(src.charCodeAt(i))) i++;
      if (i < len) {
        const quote = src.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          // '"' or "'"
          const val_start = i + 1;
          const close_q = src.indexOf(quote === 34 ? '"' : "'", val_start);
          if (close_q < 0) {
            if (collect_attrs && attr_name) attr_val = src.slice(val_start);
            return { name, closing, self_closing, end: len, attrs };
          }
          if (collect_attrs && attr_name) attr_val = src.slice(val_start, close_q);
          i = close_q + 1;
        } else {
          const val_start = i;
          while (i < len) {
            const c = src.charCodeAt(i);
            if (is_ws(c) || c === 62) break;
            i++;
          }
          if (collect_attrs && attr_name) attr_val = src.slice(val_start, i);
        }
      }
    }
    if (collect_attrs && attr_name && !(attrs as Map<string, string>).has(attr_name)) {
      (attrs as Map<string, string>).set(attr_name, attr_val);
    }
  }
  return { name, closing, self_closing, end: len, attrs };
}

function ascii_lower_code(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

/** Finds an ASCII lowercase `needle` in `src` starting at `start` without allocating a lowercased copy. */
function index_of_ascii_ci(src: string, needle: string, start: number): number {
  const nlen = needle.length;
  const limit = src.length - nlen;
  const first = needle.charCodeAt(0);
  outer: for (let p = start; p <= limit; p++) {
    if (ascii_lower_code(src.charCodeAt(p)) !== first) continue;
    for (let k = 1; k < nlen; k++) {
      if (ascii_lower_code(src.charCodeAt(p + k)) !== needle.charCodeAt(k)) continue outer;
    }
    return p;
  }
  return -1;
}

/** Finds the end of a raw-text tag (`</script` or `</style`), returning content slice and next cursor. */
function read_raw_element(
  src: string,
  start: number,
  tag: string,
): { readonly content: string; readonly next: number } {
  const needle = `</${tag}`;
  let pos = start;
  for (;;) {
    const found = index_of_ascii_ci(src, needle, pos);
    if (found < 0) return { content: '', next: src.length };
    const after = found + needle.length;
    if (after < src.length) {
      const c = src.charCodeAt(after);
      if (c !== 62 && !is_ws(c) && c !== 47) {
        pos = after;
        continue;
      }
    }
    const gt = src.indexOf('>', after);
    return {
      content: src.slice(start, found),
      next: gt < 0 ? src.length : gt + 1,
    };
  }
}

function normalize_plain(chunks: readonly string[]): string {
  return decode_html_entities(chunks.join(''))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface ParsedHtmlDocument {
  readonly title_tag: string | null;
  readonly meta: ReadonlyMap<string, string>;
  readonly time_datetime: string | null;
  readonly json_ld_blocks: readonly string[];
  readonly has_script: boolean;
  readonly article_text: string;
  readonly main_text: string;
  readonly body_text: string;
  readonly all_text: string;
}

const ATTR_TAGS = new Set(['meta', 'script', 'time']);

/** Parses an HTML document in one linear pass (metadata, JSON-LD, article/main/body text). */
export function parse_html_document(html: string): ParsedHtmlDocument {
  const len = html.length;

  const meta = new Map<string, string>();
  const json_ld_blocks: string[] = [];
  const title_chunks: string[] = [];
  const article_chunks: string[] = [];
  const main_chunks: string[] = [];
  const body_chunks: string[] = [];
  const all_chunks: string[] = [];

  let time_datetime: string | null = null;
  let has_script = false;
  let in_title = false;
  let in_article = 0;
  let in_main = 0;
  let in_body = 0;
  let skip_depth = 0;

  const push_text = (text: string) => {
    if (!text) return;
    if (in_title) title_chunks.push(text);
    if (skip_depth > 0) return;
    all_chunks.push(text);
    if (in_body > 0) body_chunks.push(text);
    if (in_main > 0) main_chunks.push(text);
    if (in_article > 0) article_chunks.push(text);
  };

  let i = 0;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      push_text(html.slice(i));
      break;
    }
    if (lt > i) {
      push_text(html.slice(i, lt));
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }

    // Declaration / processing instruction (<!DOCTYPE ...>, <?xml ...?>)
    const next_ch = lt + 1 < len ? html.charCodeAt(lt + 1) : 0;
    if (next_ch === 33 || next_ch === 63) {
      const gt = html.indexOf('>', lt + 2);
      i = gt < 0 ? len : gt + 1;
      continue;
    }

    // Peek tag name quickly to decide whether we need attributes.
    let name_pos = lt + 1;
    if (name_pos < len && html.charCodeAt(name_pos) === 47) name_pos++;
    let name_end = name_pos;
    while (name_end < len && is_tag_name_char(html.charCodeAt(name_end))) name_end++;
    const quick_name = name_end > name_pos ? html.slice(name_pos, name_end).toLowerCase() : '';
    const need_attrs = skip_depth === 0 && !in_title && ATTR_TAGS.has(quick_name);

    const tag = parse_tag(html, lt, need_attrs);
    if (!tag) {
      push_text('<');
      i = lt + 1;
      continue;
    }
    i = tag.end;

    // Raw text elements: script / style
    if (!tag.closing && !tag.self_closing && (tag.name === 'script' || tag.name === 'style')) {
      const raw = read_raw_element(html, i, tag.name);
      i = raw.next;
      if (tag.name === 'script') {
        const type = (tag.attrs.get('type') ?? '').trim().toLowerCase();
        if (type === 'application/ld+json') {
          if (skip_depth === 0 && raw.content.trim()) json_ld_blocks.push(raw.content);
        } else {
          has_script = true;
        }
      }
      continue;
    }
    if (!tag.closing && tag.self_closing && tag.name === 'script') {
      has_script = true;
      continue;
    }

    // Skipped container elements (svg, noscript, template, iframe)
    if (SKIP_CONTAINER_TAGS.has(tag.name)) {
      if (tag.closing) {
        if (skip_depth > 0) skip_depth--;
      } else if (!tag.self_closing) {
        skip_depth++;
      }
      continue;
    }

    if (skip_depth > 0) continue;

    // Title
    if (tag.name === 'title') {
      if (tag.closing) in_title = false;
      else if (!tag.self_closing && !title_chunks.length) in_title = true;
      continue;
    }

    // Metadata
    if (!tag.closing && tag.name === 'meta') {
      const key = (tag.attrs.get('name') ?? tag.attrs.get('property') ?? '').trim().toLowerCase();
      const val = (tag.attrs.get('content') ?? '').trim();
      if (key && val && !meta.has(key)) {
        meta.set(key, decode_html_entities(val));
      }
      continue;
    }
    if (!tag.closing && tag.name === 'time' && !time_datetime) {
      const dt = (tag.attrs.get('datetime') ?? '').trim();
      if (dt) time_datetime = dt;
    }

    // Structural sections
    if (tag.name === 'body') {
      if (tag.closing) in_body = Math.max(0, in_body - 1);
      else if (!tag.self_closing) in_body++;
    } else if (tag.name === 'main') {
      if (tag.closing) in_main = Math.max(0, in_main - 1);
      else if (!tag.self_closing) in_main++;
    } else if (tag.name === 'article') {
      if (tag.closing) in_article = Math.max(0, in_article - 1);
      else if (!tag.self_closing) in_article++;
    }

    // Block breaks / word spacing
    if (BLOCK_TAGS.has(tag.name)) {
      push_text('\n');
    } else {
      push_text(' ');
    }
  }

  const title_raw = decode_html_entities(title_chunks.join('')).replace(/\s+/g, ' ').trim();
  return {
    title_tag: title_raw || null,
    meta,
    time_datetime,
    json_ld_blocks,
    has_script,
    article_text: normalize_plain(article_chunks),
    main_text: normalize_plain(main_chunks),
    body_text: normalize_plain(body_chunks),
    all_text: normalize_plain(all_chunks),
  };
}

/** Converts an HTML fragment to plain text in one linear pass. */
export function html_to_plain_text(html: string): string {
  return parse_html_document(html).all_text;
}

/** Parses XML timedtext captions (`<text>` or `<p>` segments) in one linear pass. */
export function parse_xml_captions(xml: string): string {
  const len = xml.length;
  const segments: string[] = [];
  let current: string[] = [];
  let in_segment = false;
  let segment_tag = '';

  let i = 0;
  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      if (in_segment) current.push(xml.slice(i));
      break;
    }
    if (lt > i && in_segment) {
      current.push(xml.slice(i, lt));
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    const next_ch = lt + 1 < len ? xml.charCodeAt(lt + 1) : 0;
    if (next_ch === 33 || next_ch === 63) {
      const gt = xml.indexOf('>', lt + 2);
      i = gt < 0 ? len : gt + 1;
      continue;
    }
    const tag = parse_tag(xml, lt, false);
    if (!tag) {
      if (in_segment) current.push('<');
      i = lt + 1;
      continue;
    }
    i = tag.end;

    if (tag.name === 'text' || tag.name === 'p') {
      if (!tag.closing && !tag.self_closing) {
        if (in_segment && current.length) {
          const line = decode_html_entities(decode_html_entities(current.join('')))
            .replace(/\s+/g, ' ')
            .trim();
          if (line) segments.push(line);
        }
        in_segment = true;
        segment_tag = tag.name;
        current = [];
      } else if (tag.closing && in_segment && tag.name === segment_tag) {
        const line = decode_html_entities(decode_html_entities(current.join('')))
          .replace(/\s+/g, ' ')
          .trim();
        if (line) segments.push(line);
        in_segment = false;
        segment_tag = '';
        current = [];
      }
    } else if (in_segment) {
      current.push(' ');
    }
  }

  return segments.join('\n').trim();
}
