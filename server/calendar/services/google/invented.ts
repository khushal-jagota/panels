/** One invented account at the Connections boundary. Keep this object across a restart of Saving. */
import { failed, NO_ANSWER, type ActionResult } from '../../../connections/contracts.ts';
import type { Speak } from '../contracts.ts';
import { row, rows, text, type Row } from './requests.ts';

type Request = { tool: string; input: Row };
const done = (result: unknown): ActionResult => ({
  state: 'done',
  result: structuredClone(result),
});
const absent = () => failed('not_found', 'Not found', 404);
const start = (at: unknown) => row(at).date ?? row(at).dateTime;
export class InventedGoogle implements Speak {
  readonly own_address: string;
  readonly calls: Request[] = [];
  readonly calendars = new Map<string, Row>();
  readonly events = new Map<string, Map<string, Row>>();
  readonly access = new Map<string, Row[]>();
  readonly availability: Row = {};
  readonly mail: Request[] = [];
  page_size = 2500;
  oldest_mark = 0;
  before?: (call: Request) => ActionResult | undefined;
  /** Called after the change reached Google, before the caller gets an answer. */
  after_write?: (call: Request) => void | Promise<void>;
  private revision = 0;
  private readonly changes = new WeakMap<Row, number>();
  private readonly pending_calls = new Set<string>();
  constructor(address = 'alex@example.org') {
    this.own_address = address;
    this.add_calendar({
      id: address,
      summary: 'Home',
      primary: true,
      defaultReminders: [{ method: 'popup', minutes: 15 }],
    });
  }
  add_calendar(item: Row) {
    const id = String(item.id);
    this.calendars.set(id, {
      accessRole: 'owner',
      timeZone: 'UTC',
      conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] },
      ...item,
    });
    this.events.set(id, new Map());
    this.access.set(id, []);
  }
  put(item: Row, calendar = this.own_address) {
    const event: Row = { etag: 'v' + ++this.revision, ...item };
    this.events.get(calendar)!.set(String(item.id), event);
    this.changes.set(event, this.revision);
    return event;
  }
  private lose = false;
  lose_next_answer() {
    this.lose = true;
  }
  stop_after_next_write() {
    this.after_write = () => {
      this.after_write = undefined;
      throw new Error('Stopped after the change');
    };
  }
  private page(items: Row[], input: Row, events = false) {
    const offset = Number(input.pageToken ?? 0);
    const end = offset + this.page_size;
    return done({
      items: items.slice(offset, end),
      ...(end < items.length
        ? { nextPageToken: String(end) }
        : events
          ? { nextSyncToken: String(this.revision) }
          : {}),
    });
  }
  async request({ tool, input }: Parameters<Speak['request']>[0]): Promise<ActionResult> {
    if (!tool) throw new Error('Expected a named tool.');
    const call = structuredClone({ tool, input });
    this.calls.push(call);
    const forced = this.before?.(call);
    if (forced) return forced;
    const id = String(input.calendarId ?? this.own_address);
    const events = this.events.get(id);
    const eventId = String(input.eventId);
    const current = events?.get(eventId);
    const calendar = this.calendars.get(id);
    const rules = this.access.get(id) ?? [];
    const written = async (value: unknown, mail = false) => {
      if (mail && input.sendUpdates === 'all') this.mail.push(call);
      const reply = done(value);
      await this.after_write?.(call);
      if (this.lose) {
        this.lose = false;
        return failed(NO_ANSWER, 'Lost answer');
      }
      return reply;
    };
    switch (tool) {
      case 'list_calendars':
        return this.page([...this.calendars.values()], input);
      case 'get_calendar_list_entry':
        return calendar ? done(calendar) : absent();
      case 'list_acl':
        return this.page(rules, input);
      case 'create_acl_rule':
        rules.push({ id: 'rule' + ++this.revision, ...row(input.rule) });
        return written(rules.at(-1));
      case 'patch_acl_rule':
      case 'delete_acl_rule': {
        const at = rules.findIndex((r) => r.id === input.ruleId);
        if (at < 0) return absent();
        if (tool === 'delete_acl_rule') rules.splice(at, 1);
        else Object.assign(rules[at]!, input.rule);
        return written({});
      }
      case 'create_calendar':
      case 'add_calendar_to_list': {
        const key = tool === 'create_calendar' ? 'calendar' + ++this.revision : id;
        this.add_calendar({
          id: key,
          summary: input.summary ?? key,
          accessRole: tool === 'create_calendar' ? 'owner' : 'reader',
        });
        return written(this.calendars.get(key));
      }
      case 'patch_calendar':
        if (!calendar) return absent();
        Object.assign(calendar, input.calendar);
        return written(calendar);
      case 'remove_calendar_from_list':
      case 'delete_calendar':
        this.calendars.delete(id);
        this.events.delete(id);
        return written({});
      case 'free_busy_query':
        return done({ calendars: this.availability });
      case 'get_colors':
        return done({ event: { '4': { background: '#ff887c' } } });
      case 'get_event': {
        if (!current) return absent();
        if (this.pending_calls.delete(eventId)) {
          current.hangoutLink = 'https://meet.google.com/abc-defg-hij';
          current.conferenceData = {
            conferenceSolution: { key: { type: 'hangoutsMeet' } },
            entryPoints: [{ entryPointType: 'video', uri: current.hangoutLink }],
          };
        }
        return done(current);
      }
      case 'list_events':
      case 'list_event_instances': {
        if (!events || (tool === 'list_event_instances' && !current)) return absent();
        if (input.syncToken && Number(input.syncToken) < this.oldest_mark)
          return failed('expired', 'Full sync required', 410);
        const instances = tool === 'list_event_instances';
        const items = [...events.values()].filter((item) => {
          if (instances && item.recurringEventId !== eventId) return false;
          if (input.originalStart && start(item.originalStartTime) !== input.originalStart)
            return false;
          if (input.syncToken && (this.changes.get(item) ?? 0) <= Number(input.syncToken))
            return false;
          if (!input.showDeleted && item.status === 'cancelled') return false;
          if (
            input.privateExtendedProperty &&
            String(input.privateExtendedProperty) !==
              'regularStaffImport=' + row(row(item.extendedProperties).private).regularStaffImport
          )
            return false;
          if (
            input.timeMin &&
            Date.parse(String(start(item.end))) <= Date.parse(String(input.timeMin))
          )
            return false;
          if (
            input.timeMax &&
            Date.parse(String(start(item.start))) >= Date.parse(String(input.timeMax))
          )
            return false;
          return true;
        });
        return this.page(items, input, !instances);
      }
    }
    if (!events) return absent();
    const event = row(input.event);
    if (tool === 'create_event' || tool === 'import_event') {
      const key = text(event.id) ?? 'import' + ++this.revision;
      if (events.has(key)) return failed('duplicate', 'Already exists', 409);
      if (event.conferenceData) this.pending_calls.add(key);
      return written(
        this.put({ id: key, organizer: { self: true, email: this.own_address }, ...event }, id),
        tool === 'create_event',
      );
    }
    if (!current) return absent();
    if (input.ifMatch && input.ifMatch !== current.etag) return failed('version', 'Changed', 412);
    const remove = () =>
      this.put(
        {
          id: eventId,
          status: 'cancelled',
          recurringEventId: current.recurringEventId,
          originalStartTime: current.originalStartTime,
        },
        id,
      );
    switch (tool) {
      case 'move_event': {
        const to = String(input.destinationCalendarId);
        if (!this.events.has(to)) return absent();
        remove();
        return written(this.put({ ...current, etag: 'moved' }, to), true);
      }
      case 'delete_event':
        remove();
        return written(null, true);
      case 'patch_event': {
        const next = { ...current, ...event };
        delete next.etag;
        if (event.attendeesOmitted) {
          const answer = rows(event.attendees)[0]!;
          next.attendees = rows(current.attendees).map((g) =>
            g.email === answer.email ? { ...g, ...answer } : g,
          );
          delete next.attendeesOmitted;
        }
        if (event.conferenceData) this.pending_calls.add(eventId);
        if (event.conferenceData === null) delete next.hangoutLink;
        return written(this.put(next, id), true);
      }
      default:
        throw new Error('Unexpected tool ' + tool);
    }
  }
}
