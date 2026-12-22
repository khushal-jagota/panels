import type { BackendUsageWindow } from "./wire";

export const USAGE_NEARLY_SPENT_PERCENT = 90;

export type UsageWindowKind = BackendUsageWindow["kind"];

export function usageWindow(
  windows: readonly BackendUsageWindow[],
  kind: UsageWindowKind
): BackendUsageWindow | null {
  return windows.find((window) => (
    window.kind === kind && (window.model_id ?? null) === null
  )) ?? null;
}

export function usageIsNearlySpent(percent: number): boolean {
  return percent >= USAGE_NEARLY_SPENT_PERCENT;
}
