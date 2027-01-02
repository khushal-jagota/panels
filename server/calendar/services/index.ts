import type { CalendarService } from './contracts.ts';
import { outlook } from './outlook/index.ts';

export const calendar_services = new Map<string, CalendarService>([['outlook_calendar', outlook]]);
