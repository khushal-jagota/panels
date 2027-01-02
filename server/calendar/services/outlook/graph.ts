import type { Speak, NotNow, Refused, CannotTell } from '../contracts.ts';
import type { Clock } from './times.ts';
import type { Recurrence } from './rules.ts';
export interface Address {
  address?: string;
  name?: string;
}
export interface Attendee {
  emailAddress: Address;
  type?: string;
  status?: { response: string };
}
export interface Row {
  id: string;
  type?: string;
  seriesMasterId?: string;
  originalStart?: string;
  occurrenceId?: string;
  '@odata.etag'?: string;
  changeKey?: string;
  iCalUId?: string;
  subject?: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  isCancelled?: boolean;
  start: Clock;
  end: Clock;
  originalStartTimeZone?: string;
  originalEndTimeZone?: string;
  isAllDay?: boolean;
  recurrence?: Recurrence | null;
  cancelledOccurrences?: string[];
  exceptionOccurrences?: Row[];
  organizer?: Attendee;
  isOrganizer?: boolean;
  attendees?: Attendee[];
  responseStatus?: { response: string };
  isOnlineMeeting?: boolean;
  onlineMeeting?: {
    joinUrl?: string;
    conferenceId?: string;
    tollNumber?: string;
    tollFreeNumbers?: string[];
  };
  onlineMeetingUrl?: string;
  location?: { displayName?: string };
  body?: { contentType: string; content: string };
  hideAttendees?: boolean;
  showAs?: string;
  sensitivity?: string;
  isReminderOn?: boolean;
  reminderMinutesBeforeStart?: number;
  singleValueExtendedProperties?: Property[];
  '@removed'?: unknown;
}
export interface Property {
  id: string;
  value: string;
}
export const prop = (name: string) => 'String {9799c85d-57ee-47a2-a452-d7a46846fb29} Name ' + name;
export const key_property = prop('CalendarRequest');
export const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
export const select =
  'id,type,seriesMasterId,originalStart,occurrenceId,changeKey,iCalUId,subject,createdDateTime,lastModifiedDateTime,isCancelled,start,end,originalStartTimeZone,originalEndTimeZone,isAllDay,recurrence,organizer,isOrganizer,attendees,responseStatus,isOnlineMeeting,onlineMeeting,onlineMeetingUrl,location,body,hideAttendees,showAs,sensitivity,isReminderOn,reminderMinutesBeforeStart';
export const expand =
  'singleValueExtendedProperties($filter=' +
  [key_property, prop('WhileAway'), prop('Reminders')]
    .map((id) => 'id eq ' + quote(id))
    .join(' or ') +
  ')';
export type Input = Record<string, unknown>;
export class Failure extends Error {
  status: number | null;
  after: number | null;
  code: string;
  constructor(status: number | null, message: string, code = '', retry?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.after = retry && Number.isFinite(+retry) ? +retry : null;
  }
}
export const refused = (why: string): Refused => ({ is: 'refused', why });
export function later(e: unknown): NotNow {
  if (e instanceof Failure && (e.status === 401 || e.code === 'signed_out'))
    return { is: 'signed_out' };
  return { is: 'try_later', after_seconds: e instanceof Failure ? e.after : null };
}
export function failure(e: unknown, sent: boolean, answer = false): NotNow | Refused | CannotTell {
  if (e instanceof Failure) {
    if (e.status === 401 || e.status === 429 || e.code === 'signed_out') return later(e);
    if (sent && answer) return { is: 'cannot_tell' };
    if (e.status && e.status >= 400 && e.status < 500 && e.status !== 408)
      return refused(e.message);
  }
  if (sent) return { is: 'cannot_tell' };
  return e instanceof Failure
    ? later(e)
    : refused(e instanceof Error ? e.message : 'Outlook cannot make this change.');
}
export async function ask<T>(speak: Speak, tool: string, input: Input = {}): Promise<T> {
  const reply = await speak.request({ tool, input });
  if (reply.state === 'failed')
    throw new Failure(reply.status, reply.message, reply.code, reply.headers['retry-after']);
  return reply.result as T;
}
export interface Page<T> {
  value: T[];
  '@odata.nextLink'?: string;
  '@odata.deltaLink'?: string;
}
export async function all<T>(speak: Speak, tool: string, input: Input = {}) {
  const rows: T[] = [];
  let next: string | undefined;
  do {
    const page: Page<T> = await ask(speak, tool, { ...input, next });
    rows.push(...page.value);
    next = page['@odata.nextLink'];
  } while (next);
  return rows;
}
