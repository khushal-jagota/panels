/**
 * Each change of the notebook: a page, a label or a field, and one property of it at a time. The
 * files beside it hold what each of them can change.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { NOTEBOOK_ID } from '../shared/notebook.ts';
import type { Act, Change, Line, Stopped, Writer } from '../things/index.ts';
import { change_of_field, field_thing } from './changes/fields.ts';
import { change_of_label, label_thing } from './changes/labels.ts';
import { change_of_page, page_thing } from './changes/pages.ts';
import { Stop, type Made, type Property, type Writing } from './changes/contracts.ts';

interface Part {
  /** To make a whole thing, and to take that back. */
  readonly whole: Made;
  property(writing: Writing, id: string, name: string): Property;
}
const PARTS: Readonly<Record<string, Part>> = {
  page: { whole: page_thing, property: change_of_page },
  label: { whole: label_thing, property: change_of_label },
  field: { whole: field_thing, property: change_of_field },
};

export const notebook_writer = (clock: Clock): Writer => ({
  // All of it stands in our own database, so `write` judges each change, and there it is short.
  check: async (_by, changes) => changes.map(() => ({ is: 'clear' })),
  write(tx, act, changes) {
    const stopped = new Map<number, Stopped>();
    const lines: Line[] = [];
    for (const group of Map.groupBy(changes, (one) => one.together ?? one.number).values()) {
      let now = group[0]!;
      try {
        lines.push(
          ...tx.savepoint((inner) =>
            group.flatMap((change) => write_one(inner, act, (now = change), clock.nowUnix())),
          ),
        );
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        const why = `It goes in only together with change ${now.number}.`;
        for (const { number } of group) stopped.set(number, { is: 'stays', why });
        stopped.set(now.number, answer(now, error.answer));
      }
    }
    const things = lines.flatMap(({ about }) => about.map(({ kind, id }) => ({ kind, id })));
    return { stopped, lines, things };
  },
  outside: { no: 'The notebook is only in this home.' },
});
/** What cannot go back stays, and does not hold up the rest of its act. */
const answer = ({ way_back }: Change, stopped: Stopped): Stopped =>
  way_back && stopped.is === 'refused' ? { is: 'stays', why: stopped.why } : stopped;

function write_one(tx: TransactionSql, act: Act, change: Change, now: number): Line[] {
  const [about, more] = change.about;
  const part = about && Object.hasOwn(PARTS, about.kind) ? PARTS[about.kind] : undefined;
  if (!about || !part || more || about.part !== null)
    throw new PlannerError('validation', 'a change of the notebook is about one thing of it');
  const writing: Writing = { tx, act, change, now };
  const { kind, id, field } = about;
  const line = (named: string, more: Pick<Line, 'what' | 'before' | 'after'>): Line => ({
    change: change.number,
    about: [{ kind, id: named, part: null, field }],
    ...more,
    ...(change.together === undefined ? {} : { together: change.together }),
  });
  if (field === null) {
    const { whole } = part;
    if (change.saw === null) {
      const made = id ?? randomUUID();
      if (!NOTEBOOK_ID.test(made)) throw new Stop({ is: 'refused', why: 'This id is not random.' });
      if (whole.now(tx, made) !== null)
        throw new Stop({ is: 'refused', why: 'Something with this id exists.' });
      const after = whole.make(writing, made, change.wants);
      return [line(made, { what: 'made', before: null, after })];
    }
    if (id === null || change.wants !== null)
      throw new PlannerError('validation', 'a change names the property that it changes');
    const before = whole.now(tx, id);
    if (!isDeepStrictEqual(before, whole.read(change.saw)))
      throw new Stop({ is: 'changed_since', now: before });
    whole.take_away(writing, id);
    return [line(id, { what: 'deleted', before, after: null })];
  }
  if (id === null) throw new PlannerError('validation', 'a change of a property needs the id');
  const property = part.property(writing, id, field);
  const before = property.now;
  const wants = property.read(change.wants);
  if (isDeepStrictEqual(before, wants)) return [];
  if (!isDeepStrictEqual(before, property.read(change.saw)))
    throw new Stop({ is: 'changed_since', now: before });
  const { after, more_lines = [] } = property.write(wants);
  return [...more_lines, line(id, { what: property.what ?? 'changed', before, after })];
}
