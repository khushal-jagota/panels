import { Fragment, type Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { write_markdown, type PageDocument, type PageThings } from '../shared/page_blocks/index.ts';
import { PAGE_WORDS } from './configuration.ts';
import { new_id } from './saves.ts';

/** A change from one text to another. */
export interface NewText {
  readonly tr: Transform;
  /** The lines of the old page that it changes or takes out. */
  readonly touched: readonly { readonly pos: number; readonly node: Node }[];
}

type Pair = readonly [old: number | null, now: number | null];

/** The longest row of equal keys, and all others alone between them. */
function align(old: readonly string[], now: readonly string[]): Pair[] {
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let end = 0;
  const shortest = Math.min(old.length, now.length) - start;
  while (end < shortest && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const rows = old.length - start - end;
  const columns = now.length - start - end;
  const pairs: Pair[] = Array.from({ length: start }, (_, index) => [index, index]);
  const rest = Array.from({ length: end }, (_, index): Pair => [
    old.length - end + index,
    now.length - end + index,
  ]);
  if (rows * columns > PAGE_WORDS.most_comparisons)
    return [
      ...pairs,
      ...Array.from({ length: rows }, (_, index): Pair => [start + index, null]),
      ...Array.from({ length: columns }, (_, index): Pair => [null, start + index]),
      ...rest,
    ];
  const width = columns + 1;
  const length = new Uint32Array((rows + 1) * width);
  for (let row = rows - 1; row >= 0; row--)
    for (let column = columns - 1; column >= 0; column--)
      length[row * width + column] =
        old[start + row] === now[start + column]
          ? length[(row + 1) * width + column + 1]! + 1
          : Math.max(length[(row + 1) * width + column]!, length[row * width + column + 1]!);
  let row = 0;
  let column = 0;
  while (row < rows || column < columns) {
    if (row < rows && column < columns && old[start + row] === now[start + column])
      pairs.push([start + row++, start + column++]);
    else if (
      column === columns ||
      (row < rows && length[(row + 1) * width + column]! >= length[row * width + column + 1]!)
    )
      pairs.push([start + row++, null]);
    else pairs.push([null, start + column++]);
  }
  return [...pairs, ...rest];
}

interface Piece {
  readonly key: string;
  readonly nodes: readonly Node[];
  readonly size: number;
}
/** Each word with its signs, each space and each link of a line, with its marks. */
function pieces_of(line: Node): Piece[] {
  const pieces: Piece[] = [];
  line.forEach((node) => {
    const nodes = node.isText
      ? [...node.text!.matchAll(/\s+|\S+/g)].map(({ index, 0: word }) =>
          node.cut(index, index + word.length),
        )
      : [node];
    for (const one of nodes)
      pieces.push({ key: JSON.stringify(one.toJSON()), nodes: [one], size: one.nodeSize });
  });
  return pieces;
}

function likeness(old: Node, now: Node): number {
  const words_of = (node: Node): string[] =>
    node.textContent.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = words_of(old);
  const second = words_of(now);
  const left = new Map<string, number>();
  for (const word of first) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of second) {
    const count = left.get(word) ?? 0;
    if (count > 0) shared++;
    left.set(word, count - 1);
  }
  const all = Math.max(first.length, second.length);
  return all === 0 ? 1 : shared / all;
}

const is_prose = (node: Node): boolean => node.isTextblock && !node.type.spec.code;
const is_empty_line = (node: Node): boolean =>
  node.type.name === 'paragraph' && node.content.size === 0;

const with_new_ids = (node: Node): Node =>
  node.isInline
    ? node
    : node.type.create(
        'id' in node.attrs ? { ...node.attrs, id: new_id() } : node.attrs,
        node.isTextblock ? node.content : node.children.map(with_new_ids),
      );

/** The steps from a page to a new text of it. Each line that stays the same keeps its id. */
export function steps_to_new_text(page: Node, text: PageDocument, things: PageThings): NewText {
  const { schema } = page.type;
  const now = with_new_ids(schema.nodeFromJSON(text));
  const tr = new Transform(page);
  const touched: { pos: number; node: Node }[] = [];

  /** As Markdown, because the new text lacks what Markdown cannot say. Nobody took that out. */
  const keys_of = (parent: Node, parents: readonly Node[]): string[] =>
    parent.children.map((child) => {
      const around = [...parents, parent].reduceRight<Node>(
        (inner, outer) => outer.copy(Fragment.from(inner)),
        child,
      );
      return write_markdown(around.toJSON() as PageDocument, things);
    });

  const are_one = (parent: Node, old: Node, next: Node): boolean => {
    // The first line of a list item must stay a paragraph.
    const can_change_type = parent.type.spec.content === 'block+';
    if (old.type !== next.type && !(can_change_type && is_prose(old) && is_prose(next)))
      return false;
    if (old.isLeaf) return false;
    return is_empty_line(old) || likeness(old, next) >= PAGE_WORDS.same_line_from;
  };

  const change_children = (
    old: Node,
    next: Node,
    content_start: number,
    old_parents: readonly Node[],
    next_parents: readonly Node[],
  ): void => {
    const starts: number[] = [];
    old.forEach((_, offset) => starts.push(content_start + offset));
    const place = (index: number): number => starts[index] ?? content_start + old.content.size;
    const pairs = align(keys_of(old, old_parents), keys_of(next, next_parents));
    const replace = (from: number, to: number, came: readonly Node[]): void => {
      // An empty line between two blocks is not in Markdown, so nobody took it out.
      while (from < to && old.type.name === 'doc' && is_empty_line(old.child(from))) from++;
      while (from < to && old.type.name === 'doc' && is_empty_line(old.child(to - 1))) to--;
      for (let index = from; index < to; index++)
        touched.push({ pos: place(index), node: old.child(index) });
      if (from < to || came.length > 0)
        tr.replaceWith(
          tr.mapping.map(place(from), 1),
          tr.mapping.map(place(to), from === to ? 1 : -1),
          came,
        );
    };
    let at = 0;
    let old_at = 0;
    let next_at = 0;
    while (at < pairs.length) {
      // All that went and all that came between two equal blocks.
      let old_end = old_at;
      let next_end = next_at;
      for (; at < pairs.length; at++) {
        const [from, to] = pairs[at]!;
        if (from !== null && to !== null) break;
        if (from !== null) old_end++;
        else next_end++;
      }
      let first_gone = old_at;
      for (let index = old_at; index < old_end; index++) {
        const last = Math.min(next_end, next_at + PAGE_WORDS.lines_ahead);
        for (let other = next_at; other < last; other++) {
          if (!are_one(old, old.child(index), next.child(other))) continue;
          replace(first_gone, index, next.children.slice(next_at, other));
          change_node(
            old.child(index),
            next.child(other),
            place(index),
            [...old_parents, old],
            [...next_parents, next],
          );
          first_gone = index + 1;
          next_at = other + 1;
          break;
        }
      }
      replace(first_gone, old_end, next.children.slice(next_at, next_end));
      old_at = old_end + 1;
      next_at = next_end + 1;
      at++;
    }
  };

  const change_node = (
    old: Node,
    next: Node,
    pos: number,
    old_parents: readonly Node[],
    next_parents: readonly Node[],
  ): void => {
    const attrs = 'id' in old.attrs ? { ...next.attrs, id: old.attrs.id as unknown } : next.attrs;
    if (!old.isTextblock) {
      change_children(old, next, pos + 1, old_parents, next_parents);
      if (!old.hasMarkup(next.type, attrs)) tr.setNodeMarkup(tr.mapping.map(pos, 1), null, attrs);
      return;
    }
    touched.push({ pos, node: old });
    const [old_pieces, now_pieces] = [pieces_of(old), pieces_of(next)];
    const change = align(
      old_pieces.map(({ key }) => key),
      now_pieces.map(({ key }) => key),
    );
    const edits: { from: number; to: number; nodes: Node[] }[] = [];
    let at = pos + 1;
    for (const [from, to] of change) {
      const size = from === null ? 0 : old_pieces[from]!.size;
      if (from === null || to === null) {
        const last = edits.at(-1);
        const edit = last?.to === at ? last : { from: at, to: at, nodes: [] };
        if (edit !== last) edits.push(edit);
        edit.to += size;
        if (to !== null) edit.nodes.push(...now_pieces[to]!.nodes);
      }
      at += size;
    }
    for (const { from, to, nodes } of edits)
      tr.replaceWith(
        tr.mapping.map(from, 1),
        from === to ? tr.mapping.map(from, 1) : tr.mapping.map(to, -1),
        Fragment.fromArray(nodes),
      );
    if (!old.hasMarkup(next.type, attrs))
      tr.setNodeMarkup(tr.mapping.map(pos, 1), next.type, attrs);
  };

  change_children(page, now, 0, [], []);
  return { tr, touched };
}
