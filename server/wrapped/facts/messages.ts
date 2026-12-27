import type { Fact } from '../contracts.ts';
import { bare, count, says_you_are_right, short, times, unit } from '../logic/wording.ts';
import type { MonthRecord } from '../record.ts';

/** The five messages that the person sent most, each one the whole message. */
export function top_five({ own, can_quote, show }: MonthRecord): Fact | null {
  const whole = new Map<string, { sent: number; asked: number }>();
  for (const { text } of own) {
    const words = bare(text);
    if (!words || words.length > 32) continue;
    const row = whole.get(words) ?? { sent: 0, asked: 0 };
    whole.set(words, { sent: row.sent + 1, asked: row.asked + (text.includes('?') ? 1 : 0) });
  }
  const often = [...whole]
    .filter(([, { sent }]) => sent >= 3)
    .sort(([a, one], [b, other]) => other.sent - one.sent || (a < b ? -1 : 1));
  // The judge can keep some of them out, so more than five go to it.
  const shown = show(often.map(([word]) => word).filter(can_quote), 9).slice(0, 5);
  if (shown.length < 5) return null;
  const rows = shown.map((word) => {
    const { sent, asked } = whole.get(word)!;
    return { word, sent, asked, sometimes_asked: asked > 0 && asked < sent };
  });
  const is_the_top = often[4]![0] === shown[4];
  const said = rows.map(
    ({ word, sent, asked, sometimes_asked }) =>
      `“${word}” ${times(sent)}${sometimes_asked ? ` (${asked} with a question mark)` : ''}`,
  );
  return {
    id: 'top_five',
    tile: [count(rows[0]!.sent), `times “${rows[0]!.word}”`],
    scenes: ['hits'],
    says: `${is_the_top ? 'The five messages that the User sent most' : 'Five messages that the User sent often. Others came as often, so do not say that one was the most'}. Each one is the whole message: ${said.join(', ')}.`,
    values: Object.fromEntries(
      rows.flatMap(({ word, sent, asked, sometimes_asked }, i) => [
        [`word${i + 1}`, word],
        [`count${i + 1}`, count(sent)],
        ...(sometimes_asked ? [[`asked${i + 1}`, count(asked)]] : []),
      ]),
    ),
    draws: { rows: rows.map(({ word, sent }) => ({ word, count: count(sent) })) },
  };
}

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

export function why({ own }: MonthRecord): Fact | null {
  const asked = own.filter(({ text }) => /^\W*why\b/i.test(text)).length;
  if (asked < 5) return null;
  return {
    id: 'why',
    tile: [count(asked), 'times “why”'],
    scenes: ['pile'],
    says: `${count(asked)} of the User's messages start with “why”.`,
    values: { messages: unit(asked, 'message') },
    draws: { n: asked, mark: 'why' },
  };
}

export function you_are_right({ own }: MonthRecord, said_to_owner: readonly string[]): Fact | null {
  const staff = said_to_owner.filter(says_you_are_right).length;
  const user = own.filter(({ text }) => says_you_are_right(text)).length;
  if (staff < 8) return null;
  return {
    id: 'you_are_right',
    tile: [`${count(staff)} to ${count(user)}`, '“you are right”'],
    scenes: ['towers'],
    says: `The staff told the User “you are right” in ${count(staff)} messages. The User told them in ${user ? count(user) : 'none'}.`,
    values: { staff: unit(staff, 'message'), user: user ? unit(user, 'message') : 'none' },
    draws: { a: staff, b: user, labels: ['us', 'you'] },
  };
}
