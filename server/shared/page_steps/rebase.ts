import type { Node } from 'prosemirror-model';
import type { Step, Transform } from 'prosemirror-transform';
import { map_step } from './map_step.ts';
import { find_lost_words, type LostWords } from './lost_words.ts';
import { SignTrail, name_new_signs, type SignName } from './signs.ts';

/** A step that the home does not have yet. */
export interface UnsentStep {
  readonly step: Step;
  readonly inverted: Step;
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
 * Puts the steps of others under my unsent ones. `tr` starts at the page with my steps in it, and
 * ends at the page with all of them. A step of mine that has no place any more is dropped, and two
 * steps can take out each other's words. `lost` says which words must come back.
 */
export function rebase(
  tr: Transform,
  unsent: readonly UnsentStep[],
  theirs: readonly Step[],
): { unsent: UnsentStep[]; lost: LostWords[] } {
  const mine = tr.doc;
  for (const { inverted } of [...unsent].reverse()) tr.step(inverted);
  const shared = tr.doc;
  const pages_with_mine = tr.docs.slice(0, unsent.length).reverse();
  for (const step of theirs) tr.step(step);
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
  let their_trail = SignTrail.start(shared, 0);
  theirs.forEach((step, index) => {
    const at = unsent.length + index;
    their_trail = their_trail.after(
      step,
      tr.docs[at]!,
      tr.docs[at + 1] ?? with_theirs,
      name_new_signs(-index - 1),
    );
  });

  let trail = their_trail;
  const kept: UnsentStep[] = [];
  unsent.forEach(({ step }, index) => {
    const mapped = map_step(step, tr.mapping.slice(unsent.length - index));
    const before: Node = tr.doc;
    if (!mapped || !try_step(tr, mapped)) return;
    // The place of the inverse and the place of the step belong together.
    mirrors_of(tr).setMirror(unsent.length - index - 1, tr.steps.length - 1);
    kept.push({ step: mapped, inverted: mapped.invert(before) });
    trail = trail.after(mapped, before, tr.doc, (old, now) =>
      names[index]!.length === now.length ? names[index]! : name_new_signs(index + 1)(old, now),
    );
  });
  return {
    unsent: kept,
    lost: find_lost_words({ mine, my_trail, with_theirs, their_trail, page: tr.doc, trail }),
  };
}
