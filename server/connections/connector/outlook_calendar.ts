import type { CalendarRequest } from './calendar.ts';
import type { ConnectorTool } from './client.ts';
import { is_record } from '../../core/records.ts';

function operation(
  tool: string,
  description: string,
  effect: 'change' | 'delete' = 'change',
): ConnectorTool {
  return {
    tool,
    description,
    effect,
    input_schema: { type: 'object', additionalProperties: false },
  };
}
export const outlook_changes = [
  operation('create_calendar', 'Create an Outlook calendar'),
  operation('patch_calendar', 'Rename an Outlook calendar'),
  operation('delete_calendar', 'Delete an Outlook calendar and its events', 'delete'),
  operation('create_acl_rule', 'Share a calendar so another person can see it'),
  operation('patch_acl_rule', 'Change what another person can see or edit on a calendar'),
  operation('delete_acl_rule', 'Stop sharing a calendar with another person', 'delete'),
];
function id(value: unknown) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..')
    throw Error('Missing or invalid Outlook ID.');
  return encodeURIComponent(value);
}
export function outlook_calendar(
  tool: string,
  input: Readonly<Record<string, unknown>>,
): CalendarRequest | null {
  const calendars = '/me/calendars';
  const calendar = () => calendars + '/' + id(input.calendarId);
  const permissions = () => calendar() + '/calendarPermissions';
  const event = () => '/me/events/' + id(input.eventId);
  const headers: Record<string, string> = {
    Prefer:
      'IdType="ImmutableId", outlook.timezone="UTC"' +
      (input.size ? ', odata.maxpagesize=' + Number(input.size) : ''),
  };
  if (typeof input.ifMatch === 'string') headers['If-Match'] = input.ifMatch;
  const read = (endpoint: string): CalendarRequest => {
    let query = is_record(input.query) ? input.query : {};
    if (typeof input.next === 'string') {
      const url = new URL(input.next);
      if (
        url.origin !== 'https://graph.microsoft.com' ||
        decodeURIComponent(url.pathname).toLowerCase() !==
          decodeURIComponent('/v1.0' + endpoint).toLowerCase()
      )
        throw Error('Outlook returned a different calendar address.');
      query = Object.fromEntries(url.searchParams);
    }
    return { method: 'GET', endpoint, headers, query };
  };
  const write = (method: string, endpoint: string): CalendarRequest => ({
    method,
    endpoint,
    headers,
    body: input.body,
  });
  switch (tool) {
    case 'list_calendars':
      return read(calendars);
    case 'get_calendar':
      return read(input.permissions ? permissions() : calendar());
    case 'create_calendar':
      return write('POST', calendars);
    case 'patch_calendar':
      return write('PATCH', calendar());
    case 'delete_calendar':
      return write('DELETE', calendar());
    case 'create_acl_rule':
      return write('POST', permissions());
    case 'patch_acl_rule':
      return write('PATCH', permissions() + '/' + id(input.permissionId));
    case 'delete_acl_rule':
      return write('DELETE', permissions() + '/' + id(input.permissionId));
    case 'get_event':
      return read(event());
    case 'list_events':
      return read(input.eventId ? event() + '/instances' : calendar() + '/events');
    case 'list_calendar_view':
      return read(input.delta ? '/me/calendarView/delta' : calendar() + '/calendarView');
    case 'get_schedule':
      return write('POST', '/me/calendar/getSchedule');
    case 'create_event':
      return write('POST', calendar() + '/events');
    case 'update_event':
      return write('PATCH', event());
    case 'delete_event':
      return write('DELETE', event());
    case 'accept_event':
      return write('POST', event() + '/accept');
    case 'tentatively_accept_event':
      return write('POST', event() + '/tentativelyAccept');
    case 'decline_event':
      return write('POST', event() + '/decline');
    default:
      return null;
  }
}
