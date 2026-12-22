import type { BackendUsageWindow } from "./wire";

export const USAGE_NEARLY_SPENT_PERCENT = 90;

export type UsageWindowKind = BackendUsageWindow["kind"];

export function usageWindow(
  windows: readonly BackendUsageWindow[],
  kind: UsageWindowKind,
  modelId: string | null = null
): BackendUsageWindow | null {
  return windows.find((window) => (
    window.kind === kind && windowCoversModel(window, modelId)
  )) ?? null;
}

export function windowCoversModel(window: BackendUsageWindow, modelId: string | null): boolean {
  if (modelId === null) return (window.model_id ?? null) === null;
  return window.model_ids.includes(modelId);
}

export function usageIsNearlySpent(percent: number): boolean {
  return percent >= USAGE_NEARLY_SPENT_PERCENT;
}
