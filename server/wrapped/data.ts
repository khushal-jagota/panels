import { createHash } from 'node:crypto';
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
import { messages_per_job, no_message } from './facts/messages.ts';
import { answers_to_no, fact_of_character, facts_of_talk, habit_of } from './facts/talk.ts';
import { at_once } from './facts/work.ts';
import { can_show_title } from './logic/private.ts';
import { count, one_line, spread } from './logic/wording.ts';
import { held_question, judge_question } from './logic/judge.ts';
import { recipe } from './recipe.ts';
import { read_record, read_runs, read_talk, type OwnMessage } from './record.ts';

/** The writer reads this much of the words of a month, so a very large home costs the same. */
const LINES_TO_READ = 60;

/** A different number for each person, because no two have the same first message at the same time. */
const seed_of = (month: string, first: OwnMessage | undefined) =>
  1 +
  (createHash('sha256').update(`${month}/${first?.at}/${first?.text}`).digest().readUInt32BE() %
    9999);

export interface MonthCount {
  facts: MonthFacts;
  /** The length of each question that an agent gets. The estimate of the tokens comes from these. */
  question_lengths: number[];
}
export function count_month(sql: ReadSql, input: Parameters<typeof month_facts>[1]): MonthCount {
  const facts = month_facts(sql, input);
  const question = recipe(facts).length;
  const nos = facts.answers_to_no;
  return {
    facts,
    // The judge, the reader of the answers, the draft and the editor.
    question_lengths: [
      judge_question(facts.to_judge).length,
      ...(nos.length ? [held_question(nos).length] : []),
      ...[question, question],
    ],
  };
}

export function month_facts(
  sql: ReadSql,
  {
    month,
    zone,
    harmless,
    held,
  }: {
    readonly month: string;
    readonly zone: string;
    readonly harmless?: readonly string[];
    /** The places in `answers_to_no` of the answers that held on to their view. */
    readonly held?: readonly number[];
  },
): MonthFacts {
  const asked = new Set<string>();
  const known = harmless ? new Set(harmless) : null;
  const record = read_record(sql, month, zone, known, asked);
  const { edges, own, jobs, boss, managers, can_quote } = record;
  const can_stand = (text: string) => known === null || known.has(text);
  const talk = read_talk(sql, edges);
  const nos = answers_to_no(talk, record.can_read);
  const seed = seed_of(month, own[0]);
  const habit = habit_of(talk, seed);
  const facts = [
    habit && fact_of_character(habit),
    ...facts_of_talk(sql, record, zone, talk, nos, held ?? null, known !== null),
    messages_per_job(record),
    no_message(record),
    best_day(record),
    same_thing(sql, record),
    at_once(record, read_runs(sql, edges)),
    sent_back(sql, record),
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
    answers_to_no: nos,
    seed,
    character: habit?.character ?? null,
    private_names: [...record.private_names],
    numbers: [
      { label: 'jobs finished', value: count(jobs.length) },
      { label: 'messages from you', value: count(own.length) },
    ],
  };
}
