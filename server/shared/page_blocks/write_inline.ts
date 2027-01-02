import type { PageMark, PageMarkName, PageNode, PageThing, PageThings } from './contracts.ts';

interface Segment {
  node: PageNode;
  marks: PageMark[];
  blank: boolean;
}

type Piece =
  | { kind: 'text'; text: string; in_link: boolean }
  | { kind: 'open' | 'close'; sign: string }
  | { kind: 'written'; markdown: string };

/** From the outside to the inside. */
const mark_order: readonly PageMarkName[] = ['link', 'bold', 'strike', 'italic'];
const signs: Partial<Record<PageMarkName, string>> = { bold: '**', strike: '~~', italic: '_' };

export const one_line = (text: string): string => text.replace(/[\r\n]+/g, ' ');

export function thing_of(node: PageNode): PageThing {
  const { kind, thing, part } = node.attrs as { kind: string; thing: string; part?: string | null };
  return { kind, id: thing, part: part ?? null };
}

/** An entity is the one thing in a link, a title or an info string that a reader turns into other text. */
const keep_entities = (text: string): string =>
  text.replace(/&(?=#\w+;|\w+;)/g, '\\&').replace(/\\(?!&)/g, '\\\\');

export function write_address(address: string, title: string | null = null): string {
  const plain = /^[^\s()<>\\]+$/.test(address);
  const target = plain
    ? keep_entities(address)
    : `<${keep_entities(address.replace(/\r?\n|\r/g, '%0A')).replace(/[<>]/g, '\\$&')}>`;
  return title === null
    ? `(${target})`
    : `(${target} "${keep_entities(one_line(title)).replace(/"/g, '\\"')}")`;
}

export const write_info = (info: string): string =>
  keep_entities(one_line(info).trim()).replace(/`/g, '&#96;');

export function write_thing(
  thing: PageThing,
  things: PageThings,
  words = things.name_of(thing),
): string {
  return `[${escape_text(one_line(words).trim(), { in_link: true })}]${write_address(things.address_of(thing))}`;
}

function write_code(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const longest = Math.max(0, ...runs.map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const padded =
    /^`|`$/.test(text) || (/^ .* $/.test(text) && text.trim() !== '') ? ` ${text} ` : text;
  return fence + padded + fence;
}

function escape_text(
  text: string,
  around: { in_link: boolean; before?: string; after?: string },
): string {
  const { in_link, before = '', after = '' } = around;
  return text.replace(/[\\`*_[\]<&~!]/g, (sign, at: number) => {
    const previous = text[at - 1];
    const next = text[at + 1];
    const rest = text.slice(at);
    const plain = (() => {
      switch (sign) {
        case '\\':
          return next !== undefined && /[\p{L}\p{N} ]/u.test(next);
        case '*':
          return /\s/.test(previous ?? before.at(-1) ?? '') && /\s/.test(next ?? after[0] ?? '');
        case '_':
          return /[\p{L}\p{N}]/u.test(previous ?? '') && /[\p{L}\p{N}]/u.test(next ?? '');
        case '[':
          return !in_link;
        case ']':
          return !in_link && (next ?? after[0]) !== '(';
        case '<':
          // An address or a `<br>` can go on in the next piece.
          return !/^<[^\s<>]*>|^<br\s*\/?>|^<[^\s<>]*$/i.test(rest + after.slice(0, 1));
        case '&':
          return !/^&(?:#\w+|\w+);/.test(rest);
        case '~':
          return (previous ?? before.at(-1)) !== '~' && (next ?? after[0]) !== '~';
        case '!':
          return (next ?? after[0]) !== '[';
        default:
          return false;
      }
    })();
    return plain ? sign : `\\${sign}`;
  });
}

/** Markdown drops the spaces at both ends of a line. */
function without_blank_ends(segments: readonly Segment[]): Segment[] {
  const is_space = (segment: Segment) => segment.blank && segment.node.type === 'text';
  const ends_line = (segment: Segment | undefined) =>
    segment === undefined || segment.node.type === 'hardBreak';
  return segments.filter((segment, index) => {
    if (!is_space(segment)) return true;
    let before = index - 1;
    let after = index + 1;
    while (segments[before] && is_space(segments[before]!)) before--;
    while (segments[after] && is_space(segments[after]!)) after++;
    return !ends_line(segments[before]) && !ends_line(segments[after]);
  });
}

function segments_of(content: readonly PageNode[]): Segment[] {
  const segments = content.flatMap((node): Segment[] => {
    const marks = node.marks ?? [];
    if (node.type === 'hardBreak') return [{ node, marks, blank: true }];
    if (node.type !== 'text')
      return [{ node, marks: marks.filter((mark) => mark.type !== 'link'), blank: false }];
    const text = one_line(node.text ?? '');
    if (marks.some((mark) => mark.type === 'code'))
      return [{ node: { ...node, text }, marks, blank: false }];
    const words = text.trim();
    const start = text.indexOf(words);
    const [before, after] = [text.slice(0, start), text.slice(start + words.length)];
    return [before, words, after]
      .filter((part) => part !== '')
      .map((part) => ({ node: { ...node, text: part }, marks, blank: part.trim() === '' }));
  });
  return without_blank_ends(segments);
}

const mark_key = (segment: Segment, name: PageMarkName): string | null => {
  const mark = segment.marks.find(({ type }) => type === name);
  return mark ? JSON.stringify([mark.attrs?.href, mark.attrs?.title ?? null]) : null;
};

/** A sign of Markdown cannot stand beside a space on its inside, so blank ends stay outside of it. */
function pieces_of(
  segments: readonly Segment[],
  things: PageThings,
  written_break: string,
  level = 0,
  in_link = false,
): Piece[] {
  const name = mark_order[level];
  if (name === undefined) return leaves_of(segments, things, written_break, in_link);
  const pieces: Piece[] = [];
  for (let start = 0; start < segments.length;) {
    const key = mark_key(segments[start]!, name);
    let end = start + 1;
    while (end < segments.length && mark_key(segments[end]!, name) === key) end++;
    const run = segments.slice(start, end);
    start = end;
    const first = key === null ? -1 : run.findIndex((segment) => !segment.blank);
    const inside = (part: readonly Segment[], link = in_link) =>
      pieces_of(part, things, written_break, level + 1, link);
    if (first === -1) {
      pieces.push(...inside(run));
      continue;
    }
    const last = run.findLastIndex((segment) => !segment.blank) + 1;
    const mark = run[first]!.marks.find(({ type }) => type === name)!;
    pieces.push(...inside(run.slice(0, first)));
    if (name === 'link')
      pieces.push({ kind: 'written', markdown: '[' }, ...inside(run.slice(first, last), true), {
        kind: 'written',
        markdown: `]${write_address(String(mark.attrs?.href), (mark.attrs?.title as string | null) ?? null)}`,
      });
    else
      pieces.push({ kind: 'open', sign: signs[name]! }, ...inside(run.slice(first, last)), {
        kind: 'close',
        sign: signs[name]!,
      });
    pieces.push(...inside(run.slice(last)));
  }
  return pieces;
}

function leaves_of(
  segments: readonly Segment[],
  things: PageThings,
  written_break: string,
  in_link: boolean,
): Piece[] {
  const pieces: Piece[] = [];
  let code = '';
  const end_code = () => {
    if (code) pieces.push({ kind: 'written', markdown: write_code(code) });
    code = '';
  };
  for (const { node, marks } of segments) {
    if (marks.some((mark) => mark.type === 'code') && node.type === 'text') {
      code += node.text;
      continue;
    }
    end_code();
    const last = pieces.at(-1);
    if (node.type === 'hardBreak') pieces.push({ kind: 'written', markdown: written_break });
    else if (node.type === 'thing_link')
      pieces.push({ kind: 'written', markdown: write_thing(thing_of(node), things) });
    else if (last?.kind === 'text') last.text += node.text;
    else pieces.push({ kind: 'text', text: node.text!, in_link });
  }
  end_code();
  return pieces;
}

const shown = (piece: Piece | undefined): string =>
  piece === undefined
    ? ''
    : piece.kind === 'text'
      ? piece.text
      : piece.kind === 'written'
        ? piece.markdown
        : piece.sign;

const separates = (sign: string): boolean =>
  sign === '' || /[!-/:-@[-`{-~\t-\r \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/u.test(sign);
const first_sign = (text: string): string => [...text.slice(0, 2)][0] ?? '';
const last_sign = (text: string): string => [...text.slice(-2)].at(-1) ?? '';
const as_entity = (sign: string): string => `&#${sign.codePointAt(0)};`;

/**
 * `**(a)**b` is no bold text in Markdown, because a letter stands right after the sign. That letter
 * is then written as an entity.
 */
function needs_entity(delimiter: Piece | undefined, inner: string): boolean {
  if (delimiter?.kind !== 'open' && delimiter?.kind !== 'close') return false;
  return delimiter.sign === '_' || !/^[\p{L}\p{N}]$/u.test(inner);
}

/** The sign on the inside of a delimiter. A letter that fills its piece can become an entity itself. */
function inner_sign(pieces: readonly Piece[], delimiter: number, way: 1 | -1): string {
  const text = shown(pieces[delimiter + way]);
  const sign = way === 1 ? first_sign(text) : last_sign(text);
  const beyond = pieces[delimiter + 2 * way];
  return sign === text && beyond?.kind === pieces[delimiter]!.kind ? '&' : sign;
}

function write_pieces(pieces: readonly Piece[]): string {
  return pieces
    .map((piece, index) => {
      if (piece.kind !== 'text') return shown(piece);
      const before = pieces[index - 1];
      const after = pieces[index + 1];
      let { text } = piece;
      let start = '';
      let end = '';
      const last = last_sign(text);
      if (
        after?.kind === 'open' &&
        !separates(last) &&
        needs_entity(after, inner_sign(pieces, index + 1, 1))
      ) {
        end = as_entity(last);
        text = text.slice(0, text.length - last.length);
      }
      const first = first_sign(text);
      if (
        before?.kind === 'close' &&
        !separates(first) &&
        needs_entity(before, inner_sign(pieces, index - 1, -1))
      ) {
        start = as_entity(first);
        text = text.slice(first.length);
      }
      const escaped = escape_text(text, {
        in_link: piece.in_link,
        before: start || shown(before),
        after: end || shown(after),
      });
      return start + escaped + end;
    })
    .join('');
}

/** Text at the start of a line that Markdown reads as the start of a block. */
function escape_line(line: string): string {
  if (
    /^(?:#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|=+\s*$|\[[ xX]\](?:\s|$))/.test(line) ||
    /^(?=.*-)[-:|\s]+$/.test(line)
  )
    return `\\${line}`;
  return line.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

export function write_paragraph(content: readonly PageNode[], things: PageThings): string {
  const segments = segments_of(content);
  const last_words = segments.findLastIndex(({ node }) => node.type !== 'hardBreak');
  const write = (part: readonly Segment[], written_break: string) =>
    pieces_of(part, things, written_break);
  return write_pieces([
    ...write(segments.slice(0, last_words + 1), '\\\n'),
    ...write(segments.slice(last_words + 1), '<br>'),
  ])
    .split('\n')
    .map(escape_line)
    .join('\n');
}

/** For a heading and a cell of a table, which are one line in Markdown. */
export function write_line(content: readonly PageNode[], things: PageThings): string {
  return write_pieces(pieces_of(segments_of(content), things, '<br>'));
}
