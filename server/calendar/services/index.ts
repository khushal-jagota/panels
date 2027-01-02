/** Each service, by the name that Connections uses for its accounts. One line adds one. */
import type { CalendarService } from './contracts.ts';
import { google } from './google/index.ts';
import { outlook } from './outlook/index.ts';

export const calendar_services = new Map<string, CalendarService>([
  ['googlecalendar', google],
  ['outlook_calendar', outlook],
]);
