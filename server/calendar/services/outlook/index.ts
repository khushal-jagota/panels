import type { CalendarService } from '../contracts.ts';
import { calendars, set_calendar, busy } from './calendars.ts';
import { changed_since, find, their_days } from './read.ts';
import { send, tools_for } from './write.ts';
export { prepare_replacement, replacement_steps, replacement_question } from './replacement.ts';
export const outlook: CalendarService = {
  name: 'outlook',
  cannot: [
    'let_guests_change',
    'let_guests_invite',
    'hold_more_than_one_reminder',
    'hold_usual_reminders',
    'take_off_call',
    'decline_while_away',
    'move_events',
    'hold_any_rule',
    'keep_changed_days',
    'follow_calendars',
    'import_events',
  ],
  tools_for,
  calendars,
  set_calendar,
  changed_since,
  send,
  find,
  busy,
  their_days,
};
