import type { ReadSql } from '../../core/database/contracts.ts';
import type { Fact } from '../contracts.ts';
import { can_show } from '../logic/private.ts';
import { count, length_of, percent, short } from '../logic/wording.ts';
import { read_tokens, type MonthRecord, type Run } from '../record.ts';

export function at_once({ day_of, day_name }: MonthRecord, runs: readonly Run[]): Fact | null {
  const steps = runs.flatMap(({ from, to }) => [
    { at: from, by: 1 },
    { at: to, by: -1 },
  ]);
  let now = 0;
  let most = 0;
  let most_at = 0;
  for (const { at, by } of steps.sort((a, b) => a.at - b.at || a.by - b.by))
    if ((now += by) > most) [most, most_at] = [now, at];
  if (most < 3) return null;
  const day = day_name(day_of(most_at));
  return {
    id: 'at_once',
    tile: [count(most), 'at work at once'],
    scenes: ['windows'],
    says: `At one moment on ${day}, ${count(most)} of the staff were at work at the same time. That is the most of the month.`,
    values: { most: count(most), day },
    draws: { n: most },
  };
}

export function longest_shift(
  sql: ReadSql,
  { managers, heard_about }: MonthRecord,
  runs: readonly Run[],
): Fact | null {
  const [longest] = [...runs]
    .sort((a, b) => b.to - b.from - (a.to - a.from))
    .slice(0, 5)
    .flatMap(({ from, to, conversation_id }) => {
      const job = sql.get<{ id: string; title: string; manager_id: string | null }>(
        'SELECT id,title,manager_id FROM tickets WHERE conversation_id=?',
        [conversation_id],
      );
      return job && can_show(job.title) ? [{ seconds: to - from, job }] : [];
    });
  if (!longest || longest.seconds < 3 * 3600) return null;
  const { seconds, job } = longest;
  const length = length_of(seconds);
  return {
    id: 'longest_shift',
    tile: [length.replace(/ hours?/, 'h').replace(/ minutes?/, 'm'), 'longest shift'],
    scenes: ['clock'],
    says: `The longest shift without a stop: ${length}, on the job “${job.title}”.`,
    values: { length, job: job.title },
    draws: { hours: seconds / 3600 },
    cast: managers.get(job.manager_id ?? ''),
    heard: heard_about('', job.id),
  };
}

/** A token is about three quarters of a word, and a person reads about 250 words in a minute. */
const days_to_read = (tokens: number) => (tokens * 0.75) / 250 / 60 / 24;
export function reading(sql: ReadSql, { edges }: MonthRecord): Fact | null {
  const tokens = read_tokens(sql, edges);
  const days = days_to_read(tokens.all);
  if (days < 14) return null;
  const felt = days >= 730 ? `${count(days / 365.25)} years` : `${count(days)} days`;
  const size =
    tokens.all >= 1e9 ? `${short(tokens.all / 1e9)} billion` : `${count(tokens.all / 1e6)} million`;
  const again = percent(tokens.again, tokens.all);
  const [plate, under] = felt.split(' ');
  return {
    id: 'reading',
    tile: [felt, 'of reading'],
    scenes: ['shelf'],
    says: `The staff read ${size} tokens in ${edges.name}. One person who reads day and night, and never stops, needs ${felt} for that. ${again} of it they had read before.`,
    values: { tokens: size, felt, again },
    draws: { plate, under },
  };
}
