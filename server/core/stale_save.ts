import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from './contracts.ts';

/** Refuses an edit of an older version. `thing` names it for the person who edits. */
export function fail_stale_save(thing: string, detail: Record<string, unknown> = {}): never {
  throw new PlannerError(
    'revision_conflict',
    `This ${thing} changed since you opened it. Reload it to see the saved version, then make your edit again.`,
    detail,
  );
}

/**
 * `edited_from` is what the editor opened. Agents and commands can omit it, and then they overwrite.
 * A save of the value that is already stored passes: it repeats a save whose answer was lost.
 */
export function check_edited_from(
  edited_from: unknown,
  stored: unknown,
  next: unknown,
  thing: string,
  detail: Record<string, unknown> = {},
): void {
  if (edited_from === undefined || isDeepStrictEqual(next, stored)) return;
  if (!isDeepStrictEqual(edited_from, stored)) fail_stale_save(thing, detail);
}
