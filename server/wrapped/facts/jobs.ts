import type { ReadSql } from '../../core/database/contracts.ts';
import type { Fact } from '../contracts.ts';
import { can_show } from '../logic/private.ts';
import {
  count,
  length_of,
  narrow,
  starts_word,
  telling_words,
  times,
  unit,
} from '../logic/wording.ts';
import { read_sent_back, type MonthRecord } from '../record.ts';

const DAY = 86_400;

export function best_day({ edges, jobs, day_of, day_name }: MonthRecord): Fact | null {
  const by_day = Array.from({ length: edges.days }, () => 0);
  for (const { done_at } of jobs) by_day[day_of(done_at) - 1]!++;
  const most = Math.max(...by_day);
  const best = by_day.indexOf(most);
  const with_work = by_day.filter(Boolean).sort((a, b) => a - b);
  const usual = with_work[with_work.length >> 1] ?? 0;
  if (jobs.length < 8 || most < Math.max(4, usual * 2)) return null;
  const day = day_name(best + 1);
  return {
    id: 'best_day',
    tile: [count(most), `jobs on one ${day.split(' ')[0]}`],
    scenes: ['skyline'],
    says: `${count(jobs.length)} jobs finished in ${edges.name}. ${count(most)} of them on ${day}. A usual day with finished work had ${count(usual)}.`,
    values: { all: unit(jobs.length, 'job'), most: unit(most, 'job'), day },
    draws: { days: by_day, best, name: edges.name.slice(0, 3) },
  };
}

const most_common = (list: readonly (string | null)[]) => {
  const times_of = (item: string | null) => list.filter((other) => other === item).length;
  return [...new Set(list)].sort((a, b) => times_of(b) - times_of(a))[0] ?? null;
};
/** One subject that came back in the titles of many jobs. */
export function same_thing(sql: ReadSql, record: MonthRecord): Fact | null {
  const { edges, own, managers, heard_about } = record;
  const titles_of = new Map<string, Set<string>>();
  const manager_of = new Map<string, string | null>();
  for (const { title, manager_id } of sql.all<{ title: string; manager_id: string | null }>(
    'SELECT title,manager_id FROM tickets WHERE created_at>=? AND created_at<? ORDER BY created_at,id',
    [edges.from, edges.to],
  )) {
    // A series such as “Class: brakes” is a plan, not a habit.
    if (!can_show(title) || /^\S+:/.test(title)) continue;
    manager_of.set(title, manager_id);
    for (const word of telling_words(title))
      titles_of.set(word, (titles_of.get(word) ?? new Set()).add(title));
  }
  const [topic] = [...titles_of]
    .filter(([, titles]) => titles.size >= 4)
    .map(([word, titles]) => {
      const subject = starts_word(word);
      const messages = own.filter(({ text }) => subject.test(text)).length;
      return { word, titles: [...titles], messages };
    })
    .sort((a, b) => b.titles.length + b.messages - (a.titles.length + a.messages));
  if (!topic) return null;
  const { word, titles, messages } = topic;
  const in_order = titles.slice(0, 7);
  const wrote = messages > 1;
  return {
    id: 'same_thing',
    tile: [count(titles.length), `jobs about ${word.endsWith('s') ? '' : 'one '}${word}`],
    scenes: ['sign'],
    says: `${count(titles.length)} different jobs in ${edges.name} were about the same thing, “${word}”. ${titles.length > 7 ? 'The first of them, in order' : 'In order'}: ${in_order.map((title) => `“${title}”`).join(', ')}.${wrote ? ` The User wrote about it in ${count(messages)} messages.` : ''}`,
    values: {
      thing: word,
      jobs: unit(titles.length, 'job'),
      ...(wrote && { messages: unit(messages, 'message') }),
      first: titles[0]!,
      last: titles.at(-1)!,
    },
    draws: { titles: in_order },
    cast: managers.get(most_common(titles.map((title) => manager_of.get(title)!)) ?? ''),
    heard: heard_about(word),
  };
}

export function sent_back(
  sql: ReadSql,
  { edges, managers, heard_about }: MonthRecord,
): Fact | null {
  const job = read_sent_back(sql, edges).find(({ title }) => can_show(title));
  if (!job) return null;
  const manager = sql.get<{ id: string | null }>(
    'SELECT manager_id AS id FROM tickets WHERE id=?',
    [job.id],
  );
  return {
    id: 'sent_back',
    tile: [times(job.times), 'sent back'],
    scenes: ['papers'],
    says: `The job that was sent back the most: “${job.title}”, ${times(job.times)}. The version after that was accepted.`,
    values: { times: times(job.times), job: job.title },
    draws: { n: job.times },
    cast: managers.get(manager?.id ?? ''),
    heard: heard_about(job.title, job.id),
  };
}

export function fastest({ jobs, managers }: MonthRecord): Fact | null {
  const [job] = jobs
    .filter(({ title }) => can_show(title))
    .sort((a, b) => a.done_at - a.created_at - (b.done_at - b.created_at));
  if (!job || jobs.length < 8 || job.done_at - job.created_at > 5400) return null;
  const length = length_of(job.done_at - job.created_at);
  return {
    id: 'fastest',
    tile: [narrow(length), 'fastest job'],
    scenes: ['stamp'],
    says: `The fastest job from start to done: “${job.title}”, ${length}.`,
    values: { length, job: job.title },
    draws: {},
    cast: managers.get(job.manager_id ?? ''),
  };
}

export function still_open(
  sql: ReadSql,
  { edges, managers, heard_about }: MonthRecord,
): Fact | null {
  const job = sql
    .all<{ title: string; created_at: number; manager_id: string | null }>(
      `SELECT title,created_at,manager_id FROM tickets
       WHERE created_at<? AND (done_at IS NULL OR done_at>=?) AND is_backlogged=0
       ORDER BY created_at,id LIMIT 20`,
      [edges.to, edges.to],
    )
    .find(({ title }) => can_show(title));
  const days = job ? Math.floor((edges.to - job.created_at) / DAY) : 0;
  if (!job || days < 21) return null;
  return {
    id: 'still_open',
    tile: [unit(days, 'day'), 'one job, still open'],
    scenes: ['calendar'],
    says: `The oldest job that was still open at the end of ${edges.name}: “${job.title}”. It was ${count(days)} days old.`,
    values: { days: unit(days, 'day'), job: job.title },
    draws: { n: days },
    cast: managers.get(job.manager_id ?? ''),
    heard: heard_about(job.title),
  };
}

export function busiest_manager(sql: ReadSql, record: MonthRecord): Fact | null {
  const { own, jobs, managers } = record;
  const manager_of = new Map(
    sql
      .all<{ id: string; manager_id: string | null }>('SELECT id,manager_id FROM tickets')
      .map(({ id, manager_id }) => [id, manager_id]),
  );
  const rows = [...managers]
    .map(([id, cast]) => ({
      cast,
      messages: own.filter(({ to }) => to === id || manager_of.get(to) === id).length,
      done: jobs.filter(({ manager_id }) => manager_id === id).length,
    }))
    .sort((a, b) => b.done - a.done);
  const [first, ...others] = rows;
  if (!first || rows.length < 3 || first.done < 5 || !can_show(first.cast.name)) return null;
  const rest = others
    .filter(({ cast }) => can_show(cast.name))
    .slice(0, 4)
    .map(
      ({ cast, done, messages }) =>
        `“${cast.name}”: ${unit(done, 'job')}, ${unit(messages, 'message')}`,
    );
  return {
    id: 'busiest_manager',
    tile: [count(first.done), `jobs, ${first.cast.name}`],
    scenes: ['spotlight'],
    says: `The Manager with the most finished jobs: “${first.cast.name}”, ${count(first.done)} of ${count(jobs.length)}. The User wrote ${unit(first.messages, 'message')} to it and its jobs. ${rest.join('. ')}.`,
    values: {
      manager: first.cast.name,
      jobs: unit(first.done, 'job'),
      all: unit(jobs.length, 'job'),
      messages: unit(first.messages, 'message'),
    },
    draws: { cast: rows.slice(0, 6).map(({ cast }) => cast) },
    cast: first.cast,
  };
}
