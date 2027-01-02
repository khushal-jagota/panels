import type { Node } from 'prosemirror-model';
import { EditorState, type Transaction } from 'prosemirror-state';
import { findWrapping, liftTarget } from 'prosemirror-transform';
import { MoveStep, page_schema } from '../index.ts';
import { page_line, place_of, receive, steps_to_send } from '../window_line.ts';
import type { SentSteps, StepsToSend } from '../window_line.ts';

export interface RandomHome {
  /** False if the steps do not start at the newest place. */
  save(author: string, sent: StepsToSend): boolean;
  since(at: number): readonly SentSteps[];
  page(): Node;
}
/** What the writers did, to compare with the page at the end. */
export interface RandomWriting {
  /** Each word is written once. */
  readonly written: ReadonlySet<string>;
  /** A writer saw these and took them out. */
  readonly taken_out: ReadonlySet<string>;
  readonly windows: readonly Node[];
}

export function seeded_random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export const words_in = (page: Node, from = 0, to = page.content.size): string[] =>
  page.textBetween(from, to, ' ').match(/\w+\./g) ?? [];

interface Line {
  readonly pos: number;
  readonly node: Node;
}
function lines_in(page: Node): Line[] {
  const lines: Line[] = [];
  page.descendants((node, pos) => {
    if (node.isTextblock) lines.push({ pos, node });
    return !node.isTextblock;
  });
  return lines;
}

/** Two windows of one person and two agents write at the same time, with and without a connection. */
export function write_at_random(
  home: RandomHome,
  { seed, edits, sync }: { seed: number; edits: number; sync: number },
): RandomWriting {
  const random = seeded_random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const written = new Set(words_in(home.page()));
  const taken_out = new Set<string>();
  const new_word = () => {
    const word = `w${written.size}.`;
    written.add(word);
    return word;
  };
  const start = home.since(0).reduce((at, { steps }) => at + steps.length, 0);
  const windows = ['person', 'person', 'agent_1', 'agent_2'].map((author, index) => ({
    author,
    state: EditorState.create({
      doc: home.page(),
      plugins: [page_line(start, `window_${index}`)],
    }),
  }));

  const place = (page: Node): number => {
    const { pos, node } = pick(lines_in(page));
    const blanks = [...node.textContent.matchAll(/ /g)].map(({ index }) => index);
    return pos + 1 + pick([0, node.content.size, ...blanks]);
  };
  const take_out = (tr: Transaction, from: number, to: number) => {
    for (const word of words_in(tr.doc, from, to)) taken_out.add(word);
    return tr.delete(from, to);
  };
  const { heading, paragraph, bulletList, blockquote } = page_schema.nodes;
  const actions: readonly [number, (tr: Transaction) => Transaction | null][] = [
    [10, (tr) => tr.insertText(` ${new_word()} `, place(tr.doc))],
    [
      3,
      (tr) => {
        const $at = tr.doc.resolve(place(tr.doc));
        const text = page_schema.text(`${new_word()} ${new_word()}`);
        return tr.insert($at.after(1), paragraph!.create(null, text));
      },
    ],
    [
      4,
      (tr) => {
        // One word in the place of another, as in a suggestion of an agent.
        const { pos, node } = pick(lines_in(tr.doc));
        const words = [...node.textContent.matchAll(/\w+\./g)];
        if (words.length === 0) return null;
        const { index, 0: word } = pick(words);
        taken_out.add(word);
        return tr.insertText(new_word(), pos + 1 + index, pos + 1 + index + word.length);
      },
    ],
    [3, (tr) => tr.split(place(tr.doc))],
    [
      3,
      (tr) => {
        const { pos, node } = pick(lines_in(tr.doc));
        if (tr.doc.resolve(pos).parent.type.name === 'listItem') return null;
        return node.type === heading
          ? tr.setBlockType(pos + 1, pos + 1, paragraph!)
          : tr.setBlockType(pos + 1, pos + 1, heading!, { level: 2 });
      },
    ],
    [
      4,
      (tr) => {
        const $at = tr.doc.resolve(pick(lines_in(tr.doc)).pos + 1);
        const range = $at.blockRange()!;
        const target = liftTarget(range);
        if (target !== null) return tr.lift(range, target);
        const wrapping = findWrapping(range, pick([bulletList!, blockquote!]));
        return wrapping && tr.wrap(range, wrapping);
      },
    ],
    [
      2,
      (tr) => {
        const joins: number[] = [];
        tr.doc.forEach((node, pos, index) => {
          if (index > 0 && node.isTextblock && tr.doc.child(index - 1).isTextblock) joins.push(pos);
        });
        return joins.length > 0 ? tr.join(pick(joins)) : null;
      },
    ],
    [
      3,
      (tr) => {
        // A drag of a block, also out of a list or into a quote.
        const { pos, node } = pick(lines_in(tr.doc));
        const from = pick([pos, tr.doc.resolve(pos + 1).before(1)]);
        const block = from === pos ? node : tr.doc.nodeAt(from)!;
        const $target = tr.doc.resolve(pick(lines_in(tr.doc)).pos + 1);
        const at = $target.after(pick([1, $target.depth]));
        const move = new MoveStep(from, from + block.nodeSize, at);
        return tr.maybeStep(move).failed ? null : tr;
      },
    ],
    [
      1,
      (tr) => {
        if (tr.doc.childCount < 3) return null;
        const $at = tr.doc.resolve(pick(lines_in(tr.doc)).pos + 1);
        return take_out(tr, $at.before(1), $at.after(1));
      },
    ],
    [
      1,
      (tr) => {
        // A selection over several blocks.
        const ends = [place(tr.doc), place(tr.doc)].sort((a, b) => a - b) as [number, number];
        return words_in(tr.doc, ...ends).length > 12 ? null : take_out(tr, ...ends);
      },
    ],
  ];
  const deck = actions.flatMap(([times, action]) => Array.from({ length: times }, () => action));

  const sync_window = (window: (typeof windows)[number]) => {
    const pull = () => {
      const saves = home.since(place_of(window.state));
      if (saves.length > 0) window.state = window.state.apply(receive(window.state, saves));
    };
    const sent = steps_to_send(window.state);
    if (sent && home.save(window.author, sent)) return pull();
    pull();
    const again = steps_to_send(window.state);
    if (again && !home.save(window.author, again)) throw new Error('The home took no steps');
    pull();
  };
  for (let edit = 0; edit < edits; edit++) {
    const window = pick(windows);
    const tr = pick(deck)(window.state.tr);
    if (tr) window.state = window.state.apply(tr);
    for (const one of windows) if (random() < sync) sync_window(one);
  }
  for (const window of [...windows, ...windows, ...windows]) sync_window(window);
  return { written, taken_out, windows: windows.map(({ state }) => state.doc) };
}
