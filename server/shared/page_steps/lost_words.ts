import { Fragment, type Node } from 'prosemirror-model';
import type { Transform } from 'prosemirror-transform';
import { signs_in, type Sign, type SignName, type SignTrail } from './signs.ts';

/** Words that must come back, and their place in the page that lost them. */
export interface LostWords {
  readonly at: number;
  readonly content: Fragment;
  /** In the text at `at`, and not as a paragraph of their own. */
  readonly in_line: boolean;
}

interface Line {
  readonly start: number;
  readonly block: Node;
  readonly signs: Sign[];
  readonly lost: Set<number>;
}

/** All blocks with words, and blocks such as a file, that have a lost sign. */
function lines_with_loss(page: Node, is_lost: (at: number) => boolean): Line[] {
  const lines: Line[] = [];
  page.descendants((block, pos) => {
    const is_line = block.isTextblock;
    if (!is_line && !(block.isBlock && block.isLeaf)) return true;
    const start = is_line ? pos + 1 : pos;
    const signs = signs_in(page, start, is_line ? start + block.content.size : pos + 1);
    const lost = new Set(signs.filter(({ at }) => is_lost(at)).map(({ at }) => at));
    if (signs.some(({ at, shows }) => lost.has(at) && shows.trim() !== ''))
      lines.push({ start, block, signs, lost });
    return false;
  });
  return lines;
}

function pieces_of({ signs, lost }: Line): [number, number][] {
  const pieces: [number, number][] = [];
  for (const { at } of signs) {
    if (!lost.has(at)) continue;
    const last = pieces.at(-1);
    if (last?.[1] === at) last[1] = at + 1;
    else pieces.push([at, at + 1]);
  }
  return pieces;
}

/** The first place from here outward where a paragraph can stand. */
function place_for_block(page: Node, at: number, block: Node): number {
  const $at = page.resolve(at);
  for (let depth = $at.depth; depth > 0; depth--) {
    const index = $at.indexAfter(depth - 1);
    if ($at.node(depth - 1).canReplaceWith(index, index, block.type)) return $at.after(depth);
  }
  return $at.depth === 0 ? at : page.content.size;
}

/**
 * No word goes unless somebody who saw it took it out. So the page must hold all that I wrote and
 * did not take out, all that the others wrote and did not take out, and all that was there before
 * and that nobody took out.
 */
export function find_lost_words(pages: {
  /** So many of my steps does the home have now. Their words are no longer only mine. */
  confirmed: number;
  mine: Node;
  my_trail: SignTrail;
  with_theirs: Node;
  their_trail: SignTrail;
  page: Node;
  trail: SignTrail;
}): LostWords[] {
  const { confirmed, mine, my_trail, with_theirs, their_trail, page, trail } = pages;
  const place = trail.places();
  const their_place = their_trail.places();
  const is_gone = (name: SignName | undefined): name is SignName =>
    name !== undefined && place(name) === undefined;
  const sources = [
    {
      source: mine,
      source_trail: my_trail,
      is_lost: (at: number) => {
        const name = my_trail.name_at(at);
        return is_gone(name) && (name.origin > confirmed || their_place(name) !== undefined);
      },
    },
    {
      source: with_theirs,
      source_trail: their_trail,
      is_lost: (at: number) => {
        const name = their_trail.name_at(at);
        return is_gone(name) && name.origin < 0;
      },
    },
  ];
  return sources.flatMap(({ source, source_trail, is_lost }) =>
    lines_with_loss(source, is_lost).flatMap((line) => {
      const place_of = (at: number) => {
        const name = source_trail.name_at(at);
        return name && place(name);
      };
      const own_paragraph: Fragment[] = [];
      const in_line = pieces_of(line).flatMap(([from, to]): LostWords[] => {
        if (!line.block.isTextblock) return [];
        const content = line.block.content.cut(from - line.start, to - line.start);
        const before = line.signs.findLast(({ at }) => at < from && place_of(at) !== undefined);
        const after = line.signs.find(({ at }) => at >= to && place_of(at) !== undefined);
        const at = before ? place_of(before.at)! + 1 : after && place_of(after.at);
        if (at !== undefined) {
          const $at = page.resolve(at);
          if ($at.parent.canReplace($at.index(), $at.index(), content))
            return [{ at, content, in_line: true }];
        }
        own_paragraph.push(content);
        return [];
      });
      if (line.block.isTextblock && own_paragraph.length === 0) return in_line;
      const { paragraph } = page.type.schema.nodes;
      const space = Fragment.from(page.type.schema.text(' '));
      const block = line.block.isTextblock
        ? paragraph!.create(
            null,
            own_paragraph.reduce((all, content) => all.append(space).append(content)),
          )
        : line.block;
      const before = signs_in(source, 0, line.start).findLast(
        ({ at }) => place_of(at) !== undefined,
      );
      const near = before ? place_of(before.at)! : 0;
      const at = before ? place_for_block(page, near, block) : 0;
      return [...in_line, { at, content: Fragment.from(block), in_line: false }];
    }),
  );
}

export function put_back(tr: Transform, lost: readonly LostWords[]): void {
  const start = tr.mapping.maps.length;
  for (const { at, content } of lost) tr.insert(tr.mapping.slice(start).map(at, 1), content);
}
