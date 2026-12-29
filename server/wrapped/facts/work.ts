import type { Fact } from '../contracts.ts';
import { count } from '../logic/wording.ts';
import type { MonthRecord, Run } from '../record.ts';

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
