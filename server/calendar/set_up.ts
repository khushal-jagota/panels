/** What a person chooses for accounts and calendars. All of it stays in the home. */
import type { TransactionSql } from '../core/database/contracts.ts';
import type { CalendarChoices, SetupChange } from '../shared/calendar.ts';
import type { By } from '../things/index.ts';
import type { SetUpAnswer } from './contracts.ts';
import {
  account_on,
  calendar_of,
  choices_of,
  choose_for_calendar,
  connected_calendars,
  first_person,
} from './data/accounts.ts';
import { with_revision } from './data/events.ts';
import { new_account, remove_account } from './reading/index.ts';
import { CALENDAR } from './reading/speak.ts';
import type { CalendarConnections } from './reading/speak.ts';

export const DONE: SetUpAnswer = { is: 'done' };
const refused = (why: string): SetUpAnswer => ({ is: 'refused', why });
/** The person who did it, or for whom an agent did it. */
export const person_of = ({ who, for_whom }: By): string | null =>
  who.kind === 'person' ? who.id : (for_whom?.id ?? null);

/** The yes of a person for the home to read this account with no agent. */
export function turn_on(
  tx: TransactionSql,
  connections: CalendarConnections,
  account_id: string,
  person_id: string,
): SetUpAnswer {
  const account = connected_calendars(tx).find((one) => one.account_id === account_id);
  if (!account) return refused('This account is not connected.');
  if (account_on(tx, account_id)) return DONE;
  connections.permissions.approve_built_in(tx, account_id, CALENDAR, 'reading');
  const outside_person = connections.accounts.person(connections.accounts.read(account_id));
  new_account(tx, { account_id, person_id, service: account.service, outside_person });
  return DONE;
}
export function save_choice(
  tx: TransactionSql,
  connections: CalendarConnections,
  by: By,
  change: SetupChange,
): SetUpAnswer {
  if (change.is === 'account_on') {
    const person_id = person_of(by);
    if (person_id === null) return refused('Only a person can turn an account on or off.');
    if (change.on) return turn_on(tx, connections, change.account_id, person_id);
    connections.permissions.take_back_built_in(tx, change.account_id, CALENDAR);
    remove_account(tx, change.account_id);
    return DONE;
  }
  const person_id = person_of(by) ?? first_person(tx);
  if (person_id === null) return refused('Nobody opened the calendar yet.');
  const no_calendar = refused('This calendar is not there any more.');
  return with_revision(tx, () => {
    switch (change.is) {
      case 'account_colour':
        tx.run(
          `INSERT INTO calendar_account_choices VALUES (?,?,?)
           ON CONFLICT(person_id,account_id) DO UPDATE SET colour=excluded.colour`,
          [person_id, change.account_id, change.colour],
        );
        return DONE;
      case 'calendar_colour':
        if (!calendar_of(tx, change.calendar_id)) return no_calendar;
        choose_for_calendar(tx, person_id, change.calendar_id, { colour: change.colour });
        return DONE;
      case 'shown':
        if (!change.calendar_ids.every((id) => calendar_of(tx, id))) return no_calendar;
        for (const id of change.calendar_ids)
          choose_for_calendar(tx, person_id, id, { shown: change.shown ? 1 : 0 });
        return DONE;
      case 'counts_as_my_time':
        if (!calendar_of(tx, change.calendar_id)) return no_calendar;
        choose_for_calendar(tx, person_id, change.calendar_id, {
          counts_as_my_time: change.counts ? 1 : 0,
        });
        return DONE;
      case 'choices':
        save_choices(tx, person_id, { ...choices_of(tx, person_id), ...change.choices });
        return DONE;
      // These go to the service, so they need the part that saves there.
      default:
        return refused('Regular Staff cannot do this yet. Do it in the calendar of the service.');
    }
  });
}
function save_choices(tx: TransactionSql, person_id: string, choices: CalendarChoices): void {
  tx.run(
    `INSERT INTO calendar_people(person_id,choices) VALUES (?,?)
     ON CONFLICT(person_id) DO UPDATE SET choices=excluded.choices`,
    [person_id, JSON.stringify(choices)],
  );
}
/** The first opening of the page is the yes for all accounts that are connected then. */
export function note_opening(
  tx: TransactionSql,
  connections: CalendarConnections,
  person_id: string,
  now: number,
): void {
  const row = tx.get<{ opened_at: number | null }>(
    'SELECT opened_at FROM calendar_people WHERE person_id=?',
    [person_id],
  );
  if (row?.opened_at != null) return;
  with_revision(tx, () => {
    tx.run(
      `INSERT INTO calendar_people(person_id,opened_at) VALUES (?,?)
       ON CONFLICT(person_id) DO UPDATE SET opened_at=excluded.opened_at`,
      [person_id, now],
    );
    for (const { account_id } of connected_calendars(tx))
      turn_on(tx, connections, account_id, person_id);
  });
}
