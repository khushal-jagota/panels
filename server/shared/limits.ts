export const REVIEW_SKIP_LIMIT = 500;
export const USAGE_NEARLY_SPENT_PERCENT = 90;

export function usageIsNearlySpent(percent: number): boolean {
  return percent >= USAGE_NEARLY_SPENT_PERCENT;
}
