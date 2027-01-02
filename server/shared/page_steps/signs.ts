import type { Node } from 'prosemirror-model';
import type { Step } from 'prosemirror-transform';
import { MoveStep } from './move_step.ts';

/** One sign is a letter, or a node without content such as a link to a thing. Its size is 1. */
export interface Sign {
  readonly at: number;
  readonly shows: string;
}
/** Who a sign is: where it came into the page first, and its number there. */
export interface SignName {
  readonly origin: number;
  readonly number: number;
}
/** Neighbors in the page that are also neighbors in their origin. */
interface Run {
  readonly from: number;
  readonly to: number;
  readonly origin: number;
  readonly number: number;
}
/** Names for the new signs of a step. `old` are the signs that stood in the same place before. */
export type NameSigns = (
  old: readonly (Sign & { name: SignName })[],
  now: readonly Sign[],
) => readonly SignName[];

export function signs_in(page: Node, from = 0, to = page.content.size): Sign[] {
  const signs: Sign[] = [];
  page.nodesBetween(from, to, (node, pos) => {
    if (node.isText) {
      const end = Math.min(to, pos + node.nodeSize);
      for (let at = Math.max(from, pos); at < end; at++)
        signs.push({ at, shows: node.text![at - pos]! });
    } else if (node.isLeaf && pos >= from && pos < to)
      signs.push({ at: pos, shows: `\0${node.type.name}${JSON.stringify(node.attrs)}` });
    return true;
  });
  return signs;
}

/** Follows each sign of a page through its steps, so that a sign that is gone can be found. */
export class SignTrail {
  private readonly runs: readonly Run[];

  private constructor(runs: readonly Run[]) {
    this.runs = runs;
  }

  static start(page: Node, origin: number): SignTrail {
    return new SignTrail([{ from: 0, to: page.content.size, origin, number: 0 }]);
  }

  after(step: Step, before: Node, after: Node, name_signs: NameSigns): SignTrail {
    const map = step.getMap();
    if (step instanceof MoveStep) {
      const pieces = this.cut([step.from, step.to, step.at]).map((run) => {
        const from = map.map(run.from, 1);
        return { ...run, from, to: from + run.to - run.from };
      });
      return new SignTrail(joined(pieces.sort((a, b) => a.from - b.from)));
    }
    const ranges: [number, number, number, number][] = [];
    map.forEach((...range) => ranges.push(range));
    if (ranges.length === 0) return this;
    const old = ranges.flatMap(([from, to]) =>
      signs_in(before, from, to).map((sign) => ({ ...sign, name: this.name_at(sign.at)! })),
    );
    const now = ranges.flatMap(([, , from, to]) => signs_in(after, from, to));
    const names = name_signs(old, now);
    const kept = this.cut(ranges.flatMap(([from, to]) => [from, to]))
      .filter((run) => !ranges.some(([from, to]) => run.from >= from && run.to <= to))
      .map((run) => {
        const from = map.map(run.from, 1);
        return { ...run, from, to: from + run.to - run.from };
      });
    const added = now.map(({ at }, index) => ({ from: at, to: at + 1, ...names[index]! }));
    return new SignTrail(joined([...kept, ...added].sort((a, b) => a.from - b.from)));
  }

  name_at(at: number): SignName | undefined {
    let low = 0;
    let high = this.runs.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const run = this.runs[middle]!;
      if (at < run.from) high = middle - 1;
      else if (at >= run.to) low = middle + 1;
      else return { origin: run.origin, number: run.number + at - run.from };
    }
    return undefined;
  }

  /** For many questions about names. */
  places(): (name: SignName) => number | undefined {
    const by_origin = new Map<number, Run[]>();
    for (const run of this.runs) {
      const runs = by_origin.get(run.origin);
      if (runs) runs.push(run);
      else by_origin.set(run.origin, [run]);
    }
    for (const runs of by_origin.values()) runs.sort((a, b) => a.number - b.number);
    return ({ origin, number }) => {
      const runs = by_origin.get(origin) ?? [];
      let low = 0;
      let high = runs.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const run = runs[middle]!;
        if (number < run.number) high = middle - 1;
        else if (number >= run.number + run.to - run.from) low = middle + 1;
        else return run.from + number - run.number;
      }
      return undefined;
    };
  }

  private cut(at: readonly number[]): Run[] {
    return this.runs.flatMap((run) => {
      const cuts = [...new Set(at)]
        .filter((pos) => pos > run.from && pos < run.to)
        .sort((a, b) => a - b);
      return [run.from, ...cuts].map((from, index) => ({
        from,
        to: cuts[index] ?? run.to,
        origin: run.origin,
        number: run.number + from - run.from,
      }));
    });
  }
}

function joined(runs: readonly Run[]): Run[] {
  const result: Run[] = [];
  for (const run of runs) {
    const last = result.at(-1);
    if (
      last?.to === run.from &&
      last.origin === run.origin &&
      last.number + last.to - last.from === run.number
    )
      result[result.length - 1] = { ...last, to: run.to };
    else result.push(run);
  }
  return result;
}

const ends_word = (shows: string | undefined): boolean =>
  shows === undefined || /^\s$|^\0/.test(shows);

/**
 * A step can take words out and put the same words back in another form. Equal words at the start and
 * at the end keep their names. All others are new, with `origin`.
 */
export function name_new_signs(origin: number): NameSigns {
  return (old, now) => {
    const shortest = Math.min(old.length, now.length);
    let start = 0;
    while (start < shortest && old[start]!.shows === now[start]!.shows) start++;
    if (old.length === now.length && start === now.length) return old.map(({ name }) => name);
    let end = 0;
    const from_end = (signs: readonly Sign[], index: number) => signs[signs.length - 1 - index];
    while (end < shortest - start && from_end(old, end)!.shows === from_end(now, end)!.shows) end++;
    // Half a word is no equal word: "can" and "car" have nothing in common.
    const cuts_start = () =>
      !ends_word(old[start - 1]?.shows) &&
      !(ends_word(old[start]?.shows) && ends_word(now[start]?.shows));
    while (start > 0 && cuts_start()) start--;
    const cuts_end = () =>
      !ends_word(from_end(old, end - 1)?.shows) &&
      !(ends_word(from_end(old, end)?.shows) && ends_word(from_end(now, end)?.shows));
    while (end > 0 && cuts_end()) end--;
    return now.map((_, index) => {
      if (index < start) return old[index]!.name;
      const before_end = now.length - index;
      if (before_end <= end) return old[old.length - before_end]!.name;
      return { origin, number: index };
    });
  };
}
