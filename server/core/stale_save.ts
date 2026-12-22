import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from './contracts.ts';
import { is_record } from './records.ts';

export function fail_stale_save(thing: string, detail: Record<string, unknown> = {}): never {
  throw new PlannerError(
    'revision_conflict',
    `This ${thing} changed since you opened it. Reload it to see the saved version, then make your edit again.`,
    detail,
  );
}

/** The one comparison for old edits. A save of the value that is already stored is never old: it
 *  repeats a save whose answer was lost. */
export function is_old_edit(edited_from: unknown, stored: unknown, next: unknown): boolean {
  return !isDeepStrictEqual(next, stored) && !isDeepStrictEqual(edited_from, stored);
}

/**
 * `thing` names the value for the person who edits it.
 * `edited_from` is what the editor opened. Agents and commands can omit it, and then they overwrite.
 */
export function check_edited_from(
  edited_from: unknown,
  stored: unknown,
  next: unknown,
  thing: string,
  detail: Record<string, unknown> = {},
): void {
  if (edited_from !== undefined && is_old_edit(edited_from, stored, next))
    fail_stale_save(thing, detail);
}

/** Checks each saved field apart, so edits of two different fields both stay. */
export function check_edited_fields(
  edited_from: unknown,
  stored: object,
  next: object,
  fields: readonly string[],
  thing: string,
  detail: Record<string, unknown> = {},
): void {
  if (edited_from === undefined) return;
  if (!is_record(edited_from))
    throw new PlannerError('validation', `edited_from must be a ${thing} record`);
  for (const field of fields) {
    const [opened, current, submitted] = [edited_from, stored, next].map(
      (record) => (record as Record<string, unknown>)[field] ?? null,
    );
    check_edited_from(opened, current, submitted, thing, { ...detail, field });
  }
}
