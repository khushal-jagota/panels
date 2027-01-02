import type { Node } from 'prosemirror-model';
import type { Step, Transform } from 'prosemirror-transform';
import { map_step } from './map_step.ts';
import { find_lost_words, type LostWords } from './lost_words.ts';
import { SignTrail, name_new_signs, type NameSigns, type SignName } from './signs.ts';

/** A step that the home does not have yet. */
export interface UnsentStep {
  readonly step: Step;
  readonly inverted: Step;
  readonly act: string;
}
export interface IncomingStep {
  readonly step: Step;
  /** It is the next of my unsent steps, so now the home has it. */
  readonly is_mine: boolean;
}

/** ProseMirror has `setMirror`, and `prosemirror-collab` uses it, but the types leave it out. */
const mirrors_of = (tr: Transform) =>
  tr.mapping as unknown as { setMirror(first: number, second: number): void };

export function try_step(tr: Transform, step: Step): boolean {
  try {
    return !tr.maybeStep(step).failed;
  } catch {
    // ProseMirror throws for some steps that do not fit the page any more.
    return false;
  }
}

/**
 * Puts the steps of the home under my unsent ones. `tr` starts at the page with my steps in it, and
 * ends at the page with all of them. A step of mine that has no place any more is dropped, and two
 * steps can take out each other's words. `lost` says which words must come back.
 */
export function rebase(
  tr: Transform,
  unsent: readonly UnsentStep[],
  incoming: readonly IncomingStep[],
): { unsent: UnsentStep[]; lost: LostWords[] } {
  const mine = tr.doc;
  for (const { inverted } of [...unsent].reverse()) tr.step(inverted);
  const shared = tr.doc;
  const pages_with_mine = tr.docs.slice(0, unsent.length).reverse();
  let confirmed = 0;
  for (const { step, is_mine } of incoming) {
    tr.step(step);
    // The place of a step and the place of its inverse belong together.
    if (is_mine) mirrors_of(tr).setMirror(unsent.length - ++confirmed, tr.steps.length - 1);
  }
  const with_theirs = tr.doc;
  if (unsent.length === 0) return { unsent: [], lost: [] };

  const names: (readonly SignName[])[] = [];
  let my_trail = SignTrail.start(shared, 0);
  unsent.forEach(({ step }, index) => {
    const before = index === 0 ? shared : pages_with_mine[index - 1]!;
    names[index] = [];
    my_trail = my_trail.after(step, before, pages_with_mine[index]!, (old, now) => {
      names[index] = name_new_signs(index + 1)(old, now);
      return names[index]!;
    });
  });
  const same_names =
    (index: number): NameSigns =>
    (old, now) =>
      names[index]!.length === now.length ? names[index]! : name_new_signs(index + 1)(old, now);
  let their_trail = SignTrail.start(shared, 0);
  let mine_so_far = 0;
  incoming.forEach(({ step, is_mine }, index) => {
    const at = unsent.length + index;
    their_trail = their_trail.after(
      step,
      tr.docs[at]!,
      tr.docs[at + 1] ?? with_theirs,
      is_mine ? same_names(mine_so_far++) : name_new_signs(-index - 1),
    );
  });

  let trail = their_trail;
  const kept: UnsentStep[] = [];
  unsent.forEach(({ step, act }, index) => {
    if (index < confirmed) return;
    const mapped = map_step(step, tr.mapping.slice(unsent.length - index));
    const before: Node = tr.doc;
    if (!mapped || !try_step(tr, mapped)) return;
    mirrors_of(tr).setMirror(unsent.length - index - 1, tr.steps.length - 1);
    kept.push({ step: mapped, inverted: mapped.invert(before), act });
    trail = trail.after(mapped, before, tr.doc, same_names(index));
  });
  return {
    unsent: kept,
    lost: find_lost_words({
      confirmed,
      mine,
      my_trail,
      with_theirs,
      their_trail,
      page: tr.doc,
      trail,
    }),
  };
}
