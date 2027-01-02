/** Keeps the list of the calendars of an account as the service says it. */
import { createHash, randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { CalendarFields, Colour } from '../../shared/calendar.ts';
import { calendars_of } from '../data/accounts.ts';
import type { AccountRow, CalendarRow } from '../data/accounts.ts';
import { with_revision } from '../data/events.ts';
import { keep_id, known_id, new_id } from '../data/ids.ts';
import { can_reach } from '../logic/rights.ts';
import type { ServiceCalendar } from '../services/contracts.ts';

const COLOURS: readonly Colour[] = [
  ...Array.from({ length: 16 }, (_, index) => `colour-${index + 1}`),
  ...['colour-gold', 'colour-steel'],
];
/** The same calendar gets the same color again, as long as no other one has it. */
function pick_colour(sql: ReadSql, outside_id: string): Colour {
  const taken = new Set(
    sql
      .all<{ usual_colour: Colour }>('SELECT usual_colour FROM calendar_calendars')
      .map(({ usual_colour }) => usual_colour),
  );
  const first = createHash('sha256').update(outside_id).digest().readUInt16BE() % COLOURS.length;
  const in_turn = [...COLOURS.slice(first), ...COLOURS.slice(0, first)];
  return in_turn.find((colour) => !taken.has(colour)) ?? in_turn[0]!;
}

export const is_same_list = (
  sql: ReadSql,
  { account_id, calendars_read }: AccountRow,
  list: readonly ServiceCalendar[],
): boolean => {
  const old = calendars_of(sql, account_id);
  return (
    calendars_read === 1 &&
    old.length === list.length &&
    list.every(({ outside_id, ...fields }, position) => {
      const row = old[position]!;
      return (
        row.outside_id === outside_id &&
        row.position === position &&
        JSON.stringify(row.fields) === JSON.stringify(fields)
      );
    })
  );
};
/** Gives back the calendars whose events this account cannot see any more. */
export function save_calendars(
  tx: TransactionSql,
  account: AccountRow,
  list: readonly ServiceCalendar[],
): CalendarRow[] {
  const { account_id } = account;
  const old = new Map(calendars_of(tx, account_id).map((one) => [one.outside_id, one]));
  const lost: CalendarRow[] = [];
  with_revision(tx, () => {
    for (const [position, { outside_id, ...given }] of list.entries()) {
      const fields: CalendarFields = given;
      const row = old.get(outside_id);
      old.delete(outside_id);
      const json = JSON.stringify(fields);
      const can_read = can_reach(fields.access, 'busy_times');
      if (row) {
        if (!can_read && can_reach(row.fields.access, 'busy_times')) lost.push(row);
        const colour = fields.colour_in_service ?? row.usual_colour;
        // With another access, the service can show more of each event or less.
        const mark = row.fields.access === fields.access ? row.mark : null;
        const same = json === JSON.stringify(row.fields) && colour === row.usual_colour;
        if (!same || row.position !== position)
          tx.run(
            'UPDATE calendar_calendars SET fields=?,position=?,usual_colour=?,mark=? WHERE calendar_id=?',
            [json, position, colour, mark, row.calendar_id],
          );
        continue;
      }
      const id = known_id(tx, account, { calendar: outside_id }) ?? new_id();
      keep_id(tx, account, { calendar: outside_id }, id);
      tx.run(
        `INSERT INTO calendar_calendars(calendar_id,account_id,outside_id,position,fields,usual_colour)
         VALUES (?,?,?,?,?,?)`,
        [
          id,
          account_id,
          outside_id,
          position,
          json,
          fields.colour_in_service ?? pick_colour(tx, outside_id),
        ],
      );
      // A new calendar comes in as an import, and not as one change for each event.
      if (can_read && account.import_act === null)
        tx.run(
          'UPDATE calendar_accounts SET import_act=coalesce(import_act,?) WHERE account_id=?',
          [randomUUID(), account_id],
        );
    }
    if (!account.calendars_read)
      tx.run('UPDATE calendar_accounts SET calendars_read=1 WHERE account_id=?', [account_id]);
  });
  return [...lost, ...old.values()];
}
