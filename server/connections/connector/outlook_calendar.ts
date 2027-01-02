import type { CalendarRequest } from './calendar.ts';

/** Outlook still uses the connector's own fields for every tool. */
export function outlook_calendar(
  _tool: string,
  _input: Readonly<Record<string, unknown>>,
): CalendarRequest | null {
  return null;
}
