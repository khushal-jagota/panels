import { isDeepStrictEqual } from 'node:util';
import type { FieldsInService } from '../../../shared/calendar.ts';
import type { OutsideEvent, ServiceEvent, Speak, Step } from '../contracts.ts';
import { notes } from './notes.ts';
import { refused, type Row } from './graph.ts';
import { find } from './read.ts';

export const replacement_question =
  'Replace this meeting without Teams? Guests will get a cancellation and a new invitation. They must answer again.';
function clean(event: ServiceEvent): FieldsInService {
  const { title, when, rule, place, guests, guests_can, kind, reminders, busy, visibility } = event;
  const row = event.raw as Row;
  const split = notes(row.body, event.call?.is === 'of_service');
  if (split.block === null && row.body?.content)
    throw Error('Outlook did not separate the Teams details from the notes.');
  return {
    title,
    when,
    rule,
    place: /^(Microsoft )?Teams Meeting$/i.test(place.trim()) ? '' : place,
    notes: split.words,
    call: null,
    guests,
    guests_can,
    kind,
    reminders,
    busy,
    visibility,
    my_answer: null,
  };
}
interface Replacement {
  is: 'ready';
  question: string;
  make: Extract<Step, { is: 'make' }>;
  changes: readonly { day: string; after: Partial<FieldsInService> }[];
  deleted: readonly string[];
  remove: Extract<Step, { is: 'delete' }>;
}
/** Saving keeps this plan with one act. The old version stays fixed across retries. */
export async function prepare_replacement(speak: Speak, outside: OutsideEvent, key: string) {
  const found = await find(speak, outside);
  if (found.is !== 'yes') return found;
  const old = found.now;
  if (old.is !== 'series_with_days' && old.is !== 'event')
    return refused('Outlook cannot read this meeting.');
  if (old.event.my_answer !== null || old.event.call?.is !== 'of_service' || outside.day !== null)
    return refused('Only the organizer can replace the whole Teams meeting.');
  try {
    const fields = clean(old.event);
    const plan: Replacement = {
      is: 'ready',
      question: replacement_question,
      make: { is: 'make', calendar_id: outside.calendar_id, key: key + '/make', fields },
      changes:
        old.is === 'series_with_days'
          ? old.changed.map((day) => {
              const values = clean(day);
              const after = Object.fromEntries(
                Object.entries(values).filter(
                  ([k, v]) =>
                    !['rule', 'my_answer', 'call'].includes(k) &&
                    !isDeepStrictEqual(fields[k as keyof FieldsInService], v),
                ),
              );
              return { day: day.outside.day!, after };
            })
          : [],
      deleted: old.is === 'series_with_days' ? old.deleted : [],
      remove: { is: 'delete', key: key + '/remove', outside, version: old.event.version },
    };
    return plan;
  } catch (e) {
    return refused((e as Error).message);
  }
}
/** Resolve the new ID only after Saving has found the result of make. send checks the old version last. */
export function replacement_steps(plan: Replacement, created: OutsideEvent): Step[] {
  const key = plan.make.key;
  if (
    created.event_id === plan.remove.outside.event_id ||
    created.calendar_id !== plan.make.calendar_id
  )
    throw Error('Outlook did not return the replacement meeting.');
  return [
    ...plan.changes.map(({ day, after }): Step => ({
      is: 'change',
      outside: { ...created, day },
      before: {},
      after,
      version: null,
      key: key + '/change/' + day,
    })),
    ...plan.deleted.map((day): Step => ({
      is: 'delete',
      outside: { ...created, day },
      version: null,
      key: key + '/delete/' + day,
    })),
    plan.remove,
  ];
}
