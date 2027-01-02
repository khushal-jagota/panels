/**
 * Each change of the notebook: a page, a list, a label, a field or a view, and one property of it at
 * a time. The files in `changes/` hold what each of them can change.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import { NOTEBOOK_ID } from '../shared/notebook.ts';
import type { Change, Line, Stopped, Thing, Writer } from '../things/index.ts';
import { change_of_field, field_thing } from './changes/fields.ts';
import { change_of_label, label_thing } from './changes/labels.ts';
import { change_of_list, list_thing } from './changes/lists.ts';
import { change_of_page, page_thing } from './changes/pages.ts';
import { change_value } from './changes/values.ts';
import { change_of_view, view_thing } from './changes/views.ts';
import {
  about_all,
  gone,
  id_in,
  Stop,
  type Done,
  type Made,
  type Property,
  type Writing,
} from './changes/contracts.ts';
import type { NotebookParts } from './contracts.ts';
import { note_change } from './data/lists.ts';
import { page_with_id } from './data/pages.ts';

interface Part {
  /** To make a whole thing, and to take that back. */
  readonly whole: Made;
  property(writing: Writing, id: string, name: string): Property;
}
const PARTS: Readonly<Record<string, Part>> = {
  page: { whole: page_thing, property: change_of_page },
  list: { whole: list_thing, property: change_of_list },
  label: { whole: label_thing, property: change_of_label },
  field: { whole: field_thing, property: change_of_field },
  view: { whole: view_thing, property: change_of_view },
};

export const notebook_writer = (clock: Clock, parts: NotebookParts): Writer => ({
  // All of it stands in our own database, so `write` judges each change, and there it is short.
  check: async (_by, changes) => changes.map(() => ({ is: 'clear' })),
  write(tx, act, changes) {
    const stopped = new Map<number, Stopped>();
    const lines: Line[] = [];
    const days = new Set<string>();
    for (const group of Map.groupBy(changes, (one) => one.together ?? one.number).values()) {
      let now = group[0]!;
      try {
        lines.push(
          ...tx.savepoint((inner) =>
            group.flatMap((change) => {
              now = change;
              return write_one({ tx: inner, act, change, now: clock.nowUnix(), parts, days });
            }),
          ),
        );
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        const why = `It goes in only together with change ${now.number}.`;
        for (const { number } of group) stopped.set(number, { is: 'stays', why });
        stopped.set(now.number, answer(now, error.answer));
      }
    }
    if (lines.length) note_change(tx);
    if (days.size) parts.days_changed(tx, [...days]);
    const things = lines.flatMap(({ about }) => about.map(({ kind, id }) => ({ kind, id })));
    return { stopped, lines, things };
  },
  outside: { no: 'The notebook is only in this home.' },
});
/** What cannot go back stays, and does not hold up the rest of its act. */
const answer = ({ way_back }: Change, stopped: Stopped): Stopped =>
  way_back && stopped.is === 'refused' ? { is: 'stays', why: stopped.why } : stopped;

function write_one(writing: Writing): Line[] {
  const { tx, change } = writing;
  // The line of a change also names the things that show it, and an undo gives all of them back.
  const [about] = change.about;
  const part = about && Object.hasOwn(PARTS, about.kind) ? PARTS[about.kind] : undefined;
  if (!about || !part || about.part !== null)
    throw new PlannerError('validation', 'a change of the notebook is about one thing of it');
  const { kind, id, field } = about;
  const together = change.together === undefined ? {} : { together: change.together };
  const finish = (named: string, what: Line['what'], before: unknown, done: Done): Line[] => [
    ...(done.more_lines ?? []),
    {
      change: change.number,
      what,
      about: about_all({ kind, id: named }, field, done.also),
      before,
      after: done.after,
      ...together,
    },
  ];
  if (field === null) {
    const { whole } = part;
    if (change.saw === null) {
      const made = id ?? randomUUID();
      if (!NOTEBOOK_ID.test(made)) throw new Stop({ is: 'refused', why: 'This id is not random.' });
      if (whole.now(tx, made) !== null)
        throw new Stop({ is: 'refused', why: 'Something with this id exists.' });
      return finish(made, 'made', null, whole.make(writing, made, change.wants));
    }
    if (id === null || change.wants !== null)
      throw new PlannerError('validation', 'a change names the property that it changes');
    const before = whole.now(tx, id);
    if (!isDeepStrictEqual(before, whole.read(change.saw)))
      throw new Stop({ is: 'changed_since', now: before });
    whole.take_away(writing, id);
    return finish(id, 'deleted', before, { after: null, also: change.about.slice(1) as Thing[] });
  }
  if (id === null) throw new PlannerError('validation', 'a change of a property needs the id');
  const value = kind === 'page' ? id_in(field, 'value') : null;
  if (value !== null) {
    if (!page_with_id(tx, id)) gone();
    return change_value(writing, id, value).map((line) => ({ ...line, ...together }));
  }
  const property = part.property(writing, id, field);
  const before = property.now;
  const wants = property.read(change.wants);
  if (isDeepStrictEqual(before, wants)) return [];
  if (!isDeepStrictEqual(before, property.read(change.saw)))
    throw new Stop({ is: 'changed_since', now: before });
  return finish(id, property.what ?? 'changed', before, property.write(wants));
}
