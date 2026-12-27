import type { AccountLimit } from '../../../conversation/backends/contracts.ts';
import type { TurnError } from './protocol.ts';

const EVERY_MODEL = /You['’]ve hit your usage limit\./u;
const ONE_MODEL = /You['’]ve hit your usage limit for .+\. Switch to another model now\b/u;
const RESET_TIME =
  /\btry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\b/iu;
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/**
 * Codex uses `usageLimitExceeded` for spend limits and used-up credits too, and only its sentence
 * tells them apart. Null means that Codex's own words must stay.
 */
export function codex_account_limit(error: TurnError | null, now: Date): AccountLimit | null {
  if (error?.codexErrorInfo !== 'usageLimitExceeded') return null;
  const this_model_only = ONE_MODEL.test(error.message);
  if (!this_model_only && !EVERY_MODEL.test(error.message)) return null;
  return { resets_at: reset_time(error.message, now), this_model_only };
}
/** Codex writes this machine's local time, and leaves the date out when it is today. */
function reset_time(message: string, now: Date): string | null {
  const match = RESET_TIME.exec(message);
  if (match === null) return null;
  const [, month_name, day, year, hour, minute, half] = match;
  const month = month_name === undefined ? now.getMonth() : MONTHS.indexOf(month_name);
  if (month < 0) return null;
  return new Date(
    year === undefined ? now.getFullYear() : Number(year),
    month,
    day === undefined ? now.getDate() : Number(day),
    (Number(hour) % 12) + (half!.toUpperCase() === 'PM' ? 12 : 0),
    Number(minute),
  ).toISOString();
}
