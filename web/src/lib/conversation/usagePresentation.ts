import type { BackendUsageWindow } from "./wire";

export { USAGE_NEARLY_SPENT_PERCENT, usageIsNearlySpent } from "../../../../server/shared/limits";

export type UsageWindowKind = BackendUsageWindow["kind"];

export function usageWindow(
  windows: readonly BackendUsageWindow[],
  kind: UsageWindowKind
): BackendUsageWindow | null {
  return windows.find((window) => (
    window.kind === kind && (window.model_id ?? null) === null
  )) ?? null;
}
