import type { CalendarRequest } from './calendar.ts';

function segment(id: unknown): string {
  if (typeof id !== 'string' || !id || id === '.' || id === '..')
    throw new Error('Missing or invalid Google calendar or event ID.');
  return encodeURIComponent(id);
}

/** The packaged tools drop event IDs, partial replies, guest rights, nulls and If-Match. */
export function google_calendar(
  tool: string,
  input: Readonly<Record<string, unknown>>,
): CalendarRequest | null {
  const events = () => '/calendars/' + segment(input.calendarId) + '/events';
  const event = () => events() + '/' + segment(input.eventId);
  const headers = typeof input.ifMatch === 'string' ? { 'If-Match': input.ifMatch } : undefined;
  const query = { sendUpdates: 'all', conferenceDataVersion: 1 };
  switch (tool) {
    case 'create_event':
      return { method: 'POST', endpoint: events(), query, body: input.event };
    case 'import_event':
      return { method: 'POST', endpoint: events() + '/import', body: input.event };
    case 'patch_event':
      return { method: 'PATCH', endpoint: event(), query, headers, body: input.event };
    case 'delete_event':
      return { method: 'DELETE', endpoint: event(), query: { sendUpdates: 'all' }, headers };
    case 'list_event_instances': {
      const { originalStart, pageToken, maxResults, showDeleted, timeMin, timeMax } = input;
      return {
        method: 'GET',
        endpoint: event() + '/instances',
        query: { originalStart, pageToken, maxResults, showDeleted, timeMin, timeMax },
      };
    }
    default:
      return null;
  }
}
