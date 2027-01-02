import type { CalendarService } from '../contracts.ts';
import { calendar_tools, calendars, set_calendar } from './calendars.ts';
import { busy, changed_since, find, their_days } from './events.ts';
import { send, tools_for_step } from './writes.ts';

export const google: CalendarService = {
  name: 'google',
  cannot: ['repeat_calendar_creation'],
  tools_for: (change) =>
    'step' in change ? tools_for_step(change.step) : calendar_tools(change.calendar),
  calendars,
  set_calendar,
  changed_since,
  send,
  find,
  busy,
  their_days,
};
