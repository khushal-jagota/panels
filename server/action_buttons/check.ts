import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import type { ManagerPageDocument } from '../managers/contracts.ts';
import { ANSWER } from './configuration.ts';
import type { Holder } from './contracts.ts';
import { ACTION_KINDS } from './kinds/index.ts';
import { page_actions } from './logic/page_actions.ts';

/** Refuse a page with a button that a press cannot do. An action that did not change passes, so a
 *  tick on a checklist never fails for an old button. The iPhone app sends the fields of an action
 *  in any order. */
export function check_page_actions(
  tx: TransactionSql,
  holder: Holder,
  before: ManagerPageDocument | null,
  after: ManagerPageDocument | null,
  now: number,
): void {
  const known = page_actions(before);
  const names = new Set<string>();
  for (const action of page_actions(after)) {
    const { name, label, do: step, ask } = action;
    const fail = (message: string): never => {
      throw new PlannerError('validation', `button ${name || label}: ${message}`);
    };
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))
      fail('a name has lowercase letters, digits and hyphens, 64 at most.');
    if (names.has(name)) fail('another button on this page has the same name.');
    names.add(name);
    if (known.some((one) => isDeepStrictEqual(one, action))) continue;
    if (!label.trim()) fail('the label has no text.');
    if (ask !== undefined && !ask.trim()) fail('ask has no text.');
    const kind = Object.hasOwn(ACTION_KINDS, step.kind) ? ACTION_KINDS[step.kind]! : null;
    if (!kind) return fail(`do.kind is one of ${Object.keys(ACTION_KINDS).join(', ')}.`);
    for (const field of Object.keys(step))
      if (field !== 'kind' && !kind.fields.includes(field)) fail(`do.${field}: unknown field.`);
    const uses = kind.texts(step).some((text) => typeof text === 'string' && text.includes(ANSWER));
    if (uses !== (ask !== undefined))
      fail(
        `ask and ${ANSWER} go together. ask says what the User types, and ${ANSWER} is its place.`,
      );
    try {
      const missing = kind.missing?.(tx, step);
      if (missing) throw new PlannerError('validation', missing);
      kind.check(tx, holder, step, now);
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      throw new PlannerError(error.code, `button ${name}: ${error.message}`, error.detail);
    }
  }
}
