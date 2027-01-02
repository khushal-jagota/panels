import { Mapping, ReplaceAroundStep, ReplaceStep, type Step } from 'prosemirror-transform';
import { MoveMap } from './move_step.ts';

/** If a move took only one end of the range along, or put a block into it, the range is torn. */
function is_torn(step: ReplaceStep | ReplaceAroundStep, mapping: Mapping): boolean {
  return mapping.maps.slice(mapping.from, mapping.to).some((map, index) => {
    if (!(map instanceof MoveMap)) return false;
    const until_here = mapping.slice(mapping.from, mapping.from + index);
    const from = until_here.map(step.from, 1);
    const to = until_here.map(step.to, -1);
    if (from <= map.from && to >= map.to) return false;
    const from_goes = from >= map.from && from < map.to;
    const to_goes = to > map.from && to <= map.to;
    return from_goes !== to_goes || (!from_goes && map.at > from && map.at < to);
  });
}

/**
 * The step after the changes in `mapping`, or null if it has no place any more. ProseMirror does not
 * know that a block can move, so a step over a moved block needs its own care.
 */
export function map_step(step: Step, mapping: Mapping): Step | null {
  const moved = mapping.maps.slice(mapping.from, mapping.to).some((map) => map instanceof MoveMap);
  const replaces = step instanceof ReplaceStep || step instanceof ReplaceAroundStep;
  if (moved && step instanceof ReplaceStep && step.from === step.to) {
    const place = mapping.mapResult(step.from, 1);
    return place.deletedAcross ? null : new ReplaceStep(place.pos, place.pos, step.slice);
  }
  if (moved && replaces && is_torn(step, mapping)) return null;
  const mapped = step.map(mapping);
  if (mapped instanceof ReplaceAroundStep && step instanceof ReplaceAroundStep) {
    // Nothing is left to frame. `StepMap` counts such a step wrong.
    if (mapped.gapFrom === mapped.gapTo && mapped.gapTo === mapped.to) return null;
    // Somebody wrote between the frame and its content, and the step cannot hold these words.
    const grew =
      mapped.gapFrom - mapped.from > step.gapFrom - step.from ||
      mapped.to - mapped.gapTo > step.to - step.gapTo;
    if (grew) return null;
  }
  return mapped;
}
