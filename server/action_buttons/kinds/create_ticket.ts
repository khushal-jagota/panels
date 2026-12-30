import { isDeepStrictEqual } from 'node:util';
import { admitCommand } from '../../core/authority/intake.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import { is_record } from '../../core/records.ts';
import { read_manager } from '../../managers/data.ts';
import type { SavedTicket } from '../../schedules/contracts.ts';
import * as schedules from '../../schedules/data.ts';
import { details } from '../../schedules/rows.ts';
import { occurrences, timing } from '../../schedules/logic/timing.ts';
import { save_ticket } from '../../schedules/tickets.ts';
import { discover_ticket_model, write_create_ticket } from '../../tickets/routes.ts';
import type { PressAnswer } from '../../shared/pages.ts';
import type { ActionKind, Holder, Step } from '../contracts.ts';
import { save_answer } from '../data/presses.ts';
import { missing_in_ticket } from '../missing.ts';
import { day_in, day_word } from '../logic/days.ts';

const ticket_of = (step: Step): Record<string, unknown> => {
  if (!is_record(step.ticket))
    throw new PlannerError(
      'validation',
      'create_ticket needs a ticket, as for panels ticket create.',
    );
  return step.ticket;
};
const daily_at = (step: Step) => timing({ times: [step.at], zone: step.zone, daily: true });

function settings({ input, workflow, preset, reviewers }: SavedTicket) {
  return { input, workflow, preset, reviewers };
}

/** A paused match has no run time to promise. */
function plan(
  tx: TransactionSql,
  holder: Holder,
  label: string,
  step: Step,
  ticket: Record<string, unknown>,
  now: number,
): number | null {
  if (holder.kind === 'manager' && read_manager(tx, holder.id).item.settled)
    throw new PlannerError(
      'validation',
      'This Manager is settled, so its schedules do not run. Reopen it first.',
    );
  const rule = daily_at(step);
  const next = occurrences(rule, now).next!;
  const base = `Button ${label.replace(/[\r\n/]+/g, ' ').trim()}`;
  // An earlier slot can be free while a later numbered schedule still waits.
  let requested: SavedTicket | undefined;
  let active = false;
  for (const { name, kind, timing, paused, next_at } of schedules.list_schedules(tx, holder)) {
    if (kind !== 'ticket' || !('once' in timing.repeat) || (!paused && next_at !== next)) continue;
    if (name !== base && name.replace(/ (?:[2-9]|[1-9]\d+)$/, '') !== base) continue;
    const row = schedules.schedule(tx, holder, name);
    if (row.next_at !== next) continue;
    // Compare the same JSON representation that the scheduler keeps.
    requested ??= JSON.parse(JSON.stringify(save_ticket(tx, holder, ticket, now))) as SavedTicket;
    if (!isDeepStrictEqual(settings(details(row).ticket!), settings(requested))) continue;
    if (row.paused_by) return null;
    active = true;
  }
  if (active) return next;
  for (let number = 1; ; number++) {
    const name = number === 1 ? base : `${base} ${number}`;
    const row = schedules.find(tx, holder, name);
    if (row && (row.paused_by || row.next_at !== null)) continue;
    // Its one run is over.
    if (row) schedules.stop(tx, holder, name);
    const { zone, times } = rule;
    schedules.save(tx, holder, name, { ticket, zone, times, once: day_in(zone, next) }, now, false);
    return next;
  }
}

export const create_ticket: ActionKind = {
  fields: ['ticket', 'at', 'zone'],
  texts: (step) => (is_record(step.ticket) ? [step.ticket.title, step.ticket.brief] : []),
  missing: (sql, step) => missing_in_ticket(sql, ticket_of(step)),
  check(tx, holder, step, now) {
    save_ticket(tx, holder, ticket_of(step), now);
    if ('at' in step || 'zone' in step) daily_at(step);
  },
  async press({ services: { database, clock }, holder, action, press_id, fill }) {
    const step = action.do;
    const saved = ticket_of(step);
    const filled = Object.fromEntries(
      ['title', 'brief']
        .filter((key) => typeof saved[key] === 'string')
        .map((key) => [key, fill(saved[key] as string)]),
    );
    const ticket = await discover_ticket_model(database, { ...saved, ...filled });
    const what = String(ticket.title);
    const now = clock.nowUnix();
    if (step.at === undefined) {
      // The Manager creates it, so the button can do no more than its Manager.
      return database.write((tx) => {
        admitCommand(tx, holder, 'POST', '/api/tickets', {}, ticket);
        write_create_ticket(tx, ticket, holder, now);
        const answer: PressAnswer = { done: 'Created', what };
        save_answer(tx, press_id, answer);
        return answer;
      });
    }
    return database.write((tx) => {
      const at = plan(tx, holder, action.label, step, ticket, now);
      const time = String(step.at).replace(/^0/, '');
      const answer: PressAnswer = {
        done: at === null ? 'Paused' : `${day_word(step.zone as string, at, now)} ${time}`,
        what,
      };
      save_answer(tx, press_id, answer);
      return answer;
    });
  },
};
