import { google_calendar } from './google_calendar.ts';
import { outlook_calendar } from './outlook_calendar.ts';

export interface CalendarRequest {
  method: string;
  endpoint: string;
  query?: Readonly<Record<string, unknown>>;
  headers?: Readonly<Record<string, string>>;
  body?: unknown;
}

/** Only after permission for this named tool. No caller supplies a method or an endpoint. */
export function calendar_request(
  service: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): CalendarRequest | null {
  if (service === 'googlecalendar') return google_calendar(tool, input);
  if (service === 'outlook_calendar') return outlook_calendar(tool, input);
  return null;
}
