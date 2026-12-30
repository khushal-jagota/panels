export const LITELLM_RATES_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
export const RATES_TTL_MS = 24 * 60 * 60 * 1000;
export const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;
export const MAX_HOURLY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CACHE_RETENTION_DAYS = 90;
export const RATES_TIMEOUT_MS = 10 * 1000;
/** Below the agents, so a long transcript scan takes only processor time that they leave. */
export const USAGE_SCAN_NICE = 15;
export const TRANSCRIPT_CHUNK_BYTES = 64 * 1024;
/** A page that opens a window again gets the held totals until they are this old. */
export const RECORDED_WINDOW_FRESH_MS = 5 * 60 * 1000;
/** Refresh on "24 hours" makes a new window each time, so the oldest unread ones go. */
export const MAX_RECORDED_WINDOWS = 16;
