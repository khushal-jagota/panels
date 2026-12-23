import type { BackendInstanceId } from '../../drivers/core/identity.ts';
/**
 * `unsupported` is a known active backend answering that it does not report allowance. It is a
 * confirmed lack of the feature, not a failure. An offline machine, an absent source and an
 * unknown key stay `unavailable`.
 */
export type BackendUsageOutcome =
  'succeeded' | 'unavailable' | 'unauthenticated' | 'failed' | 'unsupported';
export type BackendUsageWindowKind = 'five_hour' | 'seven_day';
/** One allowance window as its provider reports it, in T3 Code's `ServerProviderUsageWindow` shape. */
export interface BackendUsageWindow {
  readonly id: string;
  readonly kind: BackendUsageWindowKind;
  readonly label: string;
  readonly used_percent: number;
  /** Null when the provider names no reset, as for an untouched Antigravity bucket. */
  readonly resets_at: Date | null;
  readonly window_duration_mins: number | null;
  readonly model_scope: string | null;
}
export interface BackendUsageResult {
  readonly backend_key: BackendInstanceId;
  readonly outcome: BackendUsageOutcome;
  readonly detail: string | null;
  readonly observed_at: Date | null;
  readonly windows: readonly BackendUsageWindow[];
}
export interface BackendUsageAccount {
  readonly account_label: string | null;
  /** The card's plan line, such as `max plan via claude.ai`, only for a confirmed sign-in. */
  readonly account_detail: string | null;
}
export interface CachedBackendUsage extends BackendUsageAccount {
  readonly observed_at: Date;
  readonly windows: readonly BackendUsageWindow[];
}
export interface FailedBackendUsage {
  readonly account_label: string | null;
  readonly outcome: Exclude<BackendUsageOutcome, 'succeeded' | 'unsupported'>;
  readonly detail: string | null;
  readonly failed_at: Date;
}
/** The detail of a refresh that never reached its machine. No machine answers with it. */
export const MACHINE_UNAVAILABLE_DETAIL = 'The machine is unavailable.';
export interface BackendUsageAdapter {
  refresh(options?: { signal?: AbortSignal }): Promise<BackendUsageResult>;
}
export interface UsageHttpResponse {
  readonly status_code: number;
  readonly body: unknown;
}
