import type { ReadSql } from '../core/database/contracts.ts';
import type { MonthFacts } from './contracts.ts';
import {
  best_day,
  busiest_manager,
  fastest,
  same_thing,
  sent_back,
  still_open,
} from './facts/jobs.ts';
import { messages_per_job, no_message, top_five, why, you_are_right } from './facts/messages.ts';
import { at_once, longest_shift, reading } from './facts/work.ts';
import { can_show } from './logic/private.ts';
import { count, one_line, spread } from './logic/wording.ts';
import { read_record, read_runs, read_said_to_owner } from './record.ts';

/** The writer reads this much of the words of a month, so a very large home costs the same. */
const LINES_TO_READ = 60;

export function month_facts(
  sql: ReadSql,
  { month, zone }: { readonly month: string; readonly zone: string },
): MonthFacts {
  const record = read_record(sql, month, zone);
  const { edges, own, jobs, boss, managers } = record;
  const runs = read_runs(sql, edges);
  const facts = [
    top_five(record),
    messages_per_job(record),
    no_message(record),
    why(record),
    best_day(record),
    same_thing(sql, record),
    at_once(record, runs),
    longest_shift(sql, record, runs),
    reading(sql, record),
    sent_back(sql, record),
    you_are_right(record, read_said_to_owner(sql, edges)),
    fastest(record),
    still_open(sql, record),
    busiest_manager(sql, record),
  ].filter((fact) => fact !== null);
  const lines = [...new Set(own.map(({ text }) => one_line(text)))].filter(
    (text) =>
      text.length >= 12 && text.length <= 90 && text.split(' ').length >= 3 && can_show(text),
  );
  return {
    month,
    name: edges.name,
    staff: [boss, ...managers.values()],
    facts,
    titles: spread(jobs.map(({ title }) => title).filter(can_show), LINES_TO_READ),
    said: spread(lines, LINES_TO_READ),
    numbers: [
      { label: 'jobs finished', value: count(jobs.length) },
      { label: 'messages from you', value: count(own.length) },
    ],
  };
}
