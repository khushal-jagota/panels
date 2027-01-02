import type { AccountLimit } from '../../../conversation/backends/contracts.ts';
import { used_up_from_words } from '../../core/question.ts';
import { parse_datetime } from '../../../conversation/backend_usage/logic/windows.ts';

const LIMITS_OF_EVERY_MODEL: readonly unknown[] = ['five_hour', 'seven_day'];
const LIMITS_OF_ONE_MODEL: readonly unknown[] = ['seven_day_opus', 'seven_day_sonnet'];
// Paid extra usage is off, so only the allowance stopped the turn. Each other reason, such as
// `org_level_disabled_until`, comes with a spend limit that a person must raise, or is not clear.
const EXTRA_USAGE_IS_OFF: readonly unknown[] = [
  undefined,
  null,
  'overage_not_provisioned',
  'org_level_disabled',
  'seat_tier_level_disabled',
  'member_level_disabled',
];
/** Read the newest `rate_limit_info`. Null means that Claude's own words must stay. */
export function claude_account_limit(
  info: Record<string, unknown> | null,
  now: Date,
): AccountLimit | null {
  if (
    info?.status !== 'rejected' ||
    info.isUsingOverage === true ||
    (info.overageStatus != null && info.overageStatus !== 'rejected') ||
    !EXTRA_USAGE_IS_OFF.includes(info.overageDisabledReason)
  )
    return null;
  const this_model_only = LIMITS_OF_ONE_MODEL.includes(info.rateLimitType);
  if (!this_model_only && !LIMITS_OF_EVERY_MODEL.includes(info.rateLimitType)) return null;
  const resets_at = parse_datetime(info.resetsAt);
  // The event is older than the reset, so it does not explain this failure.
  if (resets_at !== null && resets_at <= now) return null;
  return { resets_at: resets_at?.toISOString() ?? null, this_model_only };
}

const ONE_MODEL = /\bhit your (?:Fable|Opus|Sonnet|Haiku) limit\b/i;
const RESET_TIME =
  /\bresets (?:([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?(?:,| at) )?(\d{1,2})(?::(\d{2}))?\s?([ap])m \(([\w/+-]+)\)/i;
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** What is used up when a question got no answer. The fields of Claude Code count before its words. */
export function claude_used_up(
  info: Record<string, unknown> | null,
  words: string,
  now: Date,
): AccountLimit | null {
  const has_paid_room = info?.isUsingOverage === true || info?.overageStatus === 'allowed';
  const rejected = info?.status === 'rejected' && !has_paid_room ? info : null;
  if (rejected === null && used_up_from_words(words) === null) return null;
  const given = parse_datetime(rejected?.resetsAt);
  const resets_at = given !== null && given > now ? given : reset_time(words, now);
  return {
    resets_at: resets_at?.toISOString() ?? null,
    this_model_only: LIMITS_OF_ONE_MODEL.includes(rejected?.rateLimitType) || ONE_MODEL.test(words),
  };
}
/** Claude Code writes the time of the named zone, and leaves the date out when it is near. */
function reset_time(words: string, now: Date): Date | null {
  const match = RESET_TIME.exec(words);
  if (match === null) return null;
  const [, month_name, day, year, hour, minute, half, timeZone] = match;
  const month = month_name === undefined ? null : MONTHS.indexOf(month_name);
  if (month === -1) return null;
  try {
    const clock = (at: number) =>
      Date.parse(`${new Date(at).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T')}Z`);
    const today = new Date(clock(now.getTime()));
    const at = (later: 0 | 1) => {
      const wanted = Date.UTC(
        Number(year ?? today.getUTCFullYear()) + (month === null ? 0 : later),
        month ?? today.getUTCMonth(),
        day === undefined ? today.getUTCDate() + later : Number(day),
        (Number(hour) % 12) + (half!.toLowerCase() === 'p' ? 12 : 0),
        Number(minute ?? 0),
      );
      // The second pass corrects a clock change between the two.
      const first = 2 * wanted - clock(wanted);
      return new Date(first + wanted - clock(first));
    };
    if (at(0) > now) return at(0);
    return year === undefined ? at(1) : null;
  } catch {
    return null; // This machine does not know the zone.
  }
}
