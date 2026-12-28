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
import { can_show_title } from './logic/private.ts';
import { count, one_line, spread } from './logic/wording.ts';
import { read_record, read_runs, read_said_to_owner } from './record.ts';

/** The writer reads this much of the words of a month, so a very large home costs the same. */
const LINES_TO_READ = 60;

export function month_facts(
  sql: ReadSql,
  {
    month,
    zone,
    harmless,
  }: { readonly month: string; readonly zone: string; readonly harmless?: readonly string[] },
): MonthFacts {
  const asked = new Set<string>();
  const known = harmless ? new Set(harmless) : null;
  const record = read_record(sql, month, zone, known, asked);
  const { edges, own, jobs, boss, managers, can_quote } = record;
  const can_stand = (text: string) => known === null || known.has(text);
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
      text.length >= 12 &&
      text.length <= 90 &&
      text.split(' ').length >= 3 &&
      can_quote(text) &&
      can_stand(text),
  );
  const titles = jobs
    .map(({ title }) => title)
    .filter((title) => can_show_title(title) && can_stand(title));
  const to_read = { titles: spread(titles, LINES_TO_READ), said: spread(lines, LINES_TO_READ) };
  for (const text of [...to_read.titles, ...to_read.said]) asked.add(text);
  return {
    month,
    name: edges.name,
    staff: [boss, ...managers.values()],
    facts,
    ...to_read,
    to_judge: [...asked],
    private_names: [...record.private_names],
    numbers: [
      { label: 'jobs finished', value: count(jobs.length) },
      { label: 'messages from you', value: count(own.length) },
    ],
  };
}
