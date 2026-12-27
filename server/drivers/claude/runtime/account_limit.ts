import type { AccountLimit } from '../../../conversation/backends/contracts.ts';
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
