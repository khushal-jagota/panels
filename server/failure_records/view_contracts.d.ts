export type DesktopFailureName = 'update_failed' | 'update_interrupted' | 'screen_open_failed';
export interface FailureEvent<Kind extends string> {
  at: number;
  kind: Kind;
  reason: string;
  /** Cumulative per source, UTC minute, failure and reason. Retries reuse the count. */
  count: number;
}
