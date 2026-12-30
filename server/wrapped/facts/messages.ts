import type { Fact } from '../contracts.ts';
import { count, short, unit } from '../logic/wording.ts';
import type { MonthRecord } from '../record.ts';

export function messages_per_job({ edges, before, own, jobs }: MonthRecord): Fact | null {
  if (jobs.length < 5 || before.jobs < 5 || !own.length || !before.messages) return null;
  const now = own.length / jobs.length;
  const then = before.messages / before.jobs;
  if (Math.max(now, then) / Math.min(now, then) < 1.3) return null;
  return {
    id: 'messages_per_job',
    tile: [short(now), 'messages for each job'],
    scenes: ['crowd'],
    says: `In ${before.name} the User sent ${short(then)} messages for each finished job. In ${edges.name}, ${short(now)}. Finished jobs: ${count(before.jobs)} in ${before.name}, ${count(jobs.length)} in ${edges.name}.`,
    values: {
      before_month: before.name,
      before: short(then),
      now: short(now),
      jobs_before: unit(before.jobs, 'job'),
      jobs_now: unit(jobs.length, 'job'),
    },
    draws: {
      labels: [before.name, edges.name],
      counts: [short(then), short(now)],
      jobs: [before.jobs, jobs.length],
    },
  };
}

export function no_message({ own, jobs, show }: MonthRecord): Fact | null {
  const told = new Set(own.map(({ to }) => to));
  const alone = jobs.filter(({ id }) => !told.has(id));
  if (jobs.length < 8 || alone.length < 3) return null;
  const [one] = show(
    alone.map(({ title }) => title),
    5,
  );
  return {
    id: 'no_message',
    tile: [count(alone.length), 'jobs without a word'],
    scenes: ['grid'],
    says: `${count(alone.length)} of the ${count(jobs.length)} jobs that finished never got one message from the User.${one ? ` One of them: “${one}”.` : ''}`,
    values: {
      alone: unit(alone.length, 'job'),
      all: unit(jobs.length, 'job'),
      ...(one && { example: `“${one}”` }),
    },
    draws: { all: jobs.length, some: alone.length },
  };
}
