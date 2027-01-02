import { expect, test } from 'vitest';
import { failed } from '../../../connections/contracts.ts';
import { EVENTS, times } from '../../testing/sample_events.ts';
import type { FieldsInService, Guest } from '../../../shared/calendar.ts';
import type { CalendarChange, ChangesQuestion, OutsideEvent, Step } from '../contracts.ts';
import { google } from './index.ts';
import { InventedGoogle } from './invented.ts';
import { google_calendar_reads } from './reads.ts';
import { row, rows } from './requests.ts';

const calendar_id = 'alex@example.org';
const when = times('2027-01-12', '11:00', '12:00');
const outside: OutsideEvent = { calendar_id, event_id: 'lunch', day: null };
const fields: FieldsInService = {
  ...EVENTS[0]!.fields,
  when,
  guests: [],
  my_answer: null,
  rule: [],
  kind: { is: 'normal' },
  busy: true,
  call: null,
  notes: '',
  reminders: { are: 'usual' },
};
const lunch = {
  id: 'lunch',
  summary: 'Lunch',
  start: { dateTime: '2027-01-12T11:00:00Z' },
  end: { dateTime: '2027-01-12T12:00:00Z' },
};
const dates = { from: '2027-01-01', until: '2027-02-01' };
const guest: Guest = {
  contact_address: 'jo@example.org',
  name: 'Jo',
  optional: true,
  answer: 'waiting',
  me: false,
  room: false,
};
const make: Step = { is: 'make', calendar_id, fields, key: 'a key' };
const changes = (
  account: InventedGoogle,
  what: ChangesQuestion['what'],
  access: ChangesQuestion['access'] = 'own',
) => google.changed_since(account, { calendar_id: account.own_address, access, what });
function allowed(account: InventedGoogle, from: number, tools: readonly string[]) {
  for (const call of account.calls.slice(from)) expect(tools).toContain(call.tool);
}
async function set(account: InventedGoogle, calendar: CalendarChange) {
  const from = account.calls.length;
  const result = await google.set_calendar(account, calendar);
  allowed(account, from, google.tools_for({ calendar }));
  return result;
}
async function send(account: InventedGoogle, step: Step) {
  const from = account.calls.length;
  const result = await google.send(account, step);
  allowed(account, from, google.tools_for({ step }));
  return result;
}

// A calendar on the second account or page must not disappear behind a failed share list.
test('calendar lists, sharing and an uncertain creation stay with their account', async () => {
  const a = new InventedGoogle(),
    b = new InventedGoogle('ben@example.org');
  a.page_size = 1;
  a.before = ({ tool }) =>
    tool === 'list_acl' ? failed('forbidden', 'Not shared', 403) : undefined;
  a.add_calendar({ id: 'busy@example.org', accessRole: 'freeBusyReader' });
  a.add_calendar({ id: 'none@example.org', accessRole: 'none' });
  b.add_calendar({ id: 'other', accessRole: 'reader' });
  expect(await google.calendars(a)).toMatchObject({
    calendars: [
      {
        outside_id: calendar_id,
        usual_reminders: [{ minutes_before: 15 }],
        makes_calls: 'Google Meet',
      },
      { access: 'busy_times' },
      { access: 'nothing' },
    ],
  });
  expect(await google.calendars(b)).toMatchObject({
    calendars: [{ outside_id: b.own_address }, { access: 'see' }],
  });
  allowed(a, 0, google_calendar_reads.tools);
  a.before = undefined;
  const created = await set(a, { is: 'make', key: 'work', name: 'Work' });
  if (created.is !== 'done' || !created.calendar) throw Error('Missing calendar');
  const id = created.calendar.outside_id;
  expect(await set(a, { is: 'rename', name: 'Desk', calendar_id: id })).toMatchObject({
    calendar: { name: 'Desk' },
  });
  for (const access of ['see', 'change', 'nothing'] as const) {
    const contact_address = 'jo@example.org';
    expect(await set(a, { is: 'share', access, calendar_id: id, contact_address })).toMatchObject({
      calendar: { shared_with: access === 'nothing' ? [] : [{ access, contact_address }] },
    });
  }
  expect(await set(a, { is: 'delete', calendar_id: id })).toEqual({ is: 'done', calendar: null });
  const address = 'club@example.org';
  expect(await set(a, { is: 'follow', address })).toMatchObject({ calendar: { followed: true } });
  await set(a, { is: 'stop_following', calendar_id: address });
  expect(a.calendars.has(address)).toBe(false);
  a.lose_next_answer();
  expect(await set(a, { is: 'make', name: 'Art', key: 'art' })).toEqual({ is: 'cannot_tell' });
  expect([...a.calendars.values()].filter((c) => c.summary === 'Art')).toHaveLength(1);
  expect(google.cannot).toContain('repeat_calendar_creation');
});

// A limited first read must never become the scope of later changes.
test('the last full page gives the mark, and later pages keep the original question', async () => {
  const a = new InventedGoogle();
  a.page_size = 1;
  a.put({
    ...lunch,
    colorId: '4',
    description: '<b>Lunch</b>',
    conferenceData: {
      conferenceSolution: { key: { type: 'hangoutsMeet' } },
      entryPoints: [{ entryPointType: 'phone', label: '+1 555', pin: '82' }],
    },
  });
  a.put({
    id: 'gone',
    status: 'cancelled',
    start: { date: '2080-01-01' },
    end: { date: '2080-01-02' },
  });
  expect(await changes(a, { is: 'dates', dates })).toMatchObject({
    is: 'complete',
    mark: null,
    found: [
      {
        event: {
          notes: '**Lunch**',
          colour_in_service: '#ff887c',
          call: { phones: [{ number: '+1 555', code: '82' }] },
        },
      },
    ],
  });
  const first = await changes(a, { is: 'everything' });
  if (first.is !== 'part') throw Error('Missing next page');
  const last = await changes(a, { is: 'next_part', next: first.next });
  if (last.is !== 'complete' || !last.mark) throw Error('Missing mark');
  expect(last.found).toEqual([{ is: 'deleted', outside: { ...outside, event_id: 'gone' } }]);
  const since = { is: 'since', mark: last.mark.mark } as const;
  expect(await changes(a, since)).toMatchObject({ found: [] });
  a.put({ id: 'late', start: { date: '2100-01-01' }, end: { date: '2100-01-02' } });
  a.put({ id: 'broken' });
  const extra = await changes(a, since);
  if (extra.is !== 'part') throw Error('Expected two changes');
  expect(extra.found).toMatchObject([{ event: { when: { first: '2100-01-01' } } }]);
  expect(await changes(a, { is: 'next_part', next: extra.next })).toMatchObject({
    found: [{ is: 'unreadable' }],
  });
  a.before = () => failed('expired', 'Full sync required', 400);
  expect(await changes(a, since)).toEqual({ is: 'mark_too_old' });
  a.before = undefined;
  a.oldest_mark = 3;
  expect(await changes(a, since)).toEqual({ is: 'mark_too_old' });
  expect(await changes(a, { is: 'dates', dates }, 'busy_times')).toMatchObject({
    found: [{ event: { details_hidden: true, title: '', raw: {} } }],
  });
  expect(await changes(a, { is: 'everything' }, 'nothing')).toMatchObject({ is: 'refused' });
  allowed(a, 0, google_calendar_reads.tools);
});

test('busy times distinguish no access from no reply and include every guest', async () => {
  const a = new InventedGoogle();
  const addresses = Array.from({ length: 51 }, (_, i) => i + '@example.org');
  const range = { from: '2027-01-01T10:00:00Z', until: '2027-01-01T12:00:00Z' };
  a.availability[addresses[0]!] = { errors: [{ reason: 'notFound' }] };
  a.availability[addresses[50]!] = { busy: [{ start: range.from, end: range.until }] };
  const answer = await google.busy(a, { contact_addresses: addresses, range });
  if (answer.is !== 'done') throw Error('Missing busy times');
  expect(answer.people.size).toBe(51);
  expect(answer.people.get(addresses[0]!)).toEqual({ is: 'cannot_see' });
  expect(answer.people.get(addresses[1]!)).toEqual({ is: 'not_read' });
  expect(answer.people.get(addresses[50]!)).toEqual({ is: 'seen', busy: [range] });
  allowed(a, 0, google_calendar_reads.tools);
});

// A restart must not duplicate a meeting or notify its guests twice.
test('find recovers creates and private imports after the caller stops', async () => {
  const a = new InventedGoogle();
  a.stop_after_next_write();
  const create = { ...make, fields: { ...fields, guests: [guest] } };
  await expect(send(a, create)).rejects.toThrow('Stopped');
  const found = await google.find(a, { calendar_id, made_with: make.key });
  expect(found).toMatchObject({
    is: 'yes',
    now: { event: { outside: { event_id: expect.stringMatching(/^[0-9a-v]{5,}$/) } } },
  });
  expect(await send(a, create)).toMatchObject({ is: 'done' });
  expect(a.mail).toHaveLength(1);
  const copy: Step = { ...create, is: 'import', key: 'copy', shared_uid: 'external@example.org' };
  a.lose_next_answer();
  expect(await send(a, copy)).toEqual({ is: 'cannot_tell' });
  expect(await google.find(a, { calendar_id, made_with: 'copy' })).toMatchObject({
    is: 'yes',
    now: { event: { shared_uid: copy.shared_uid } },
  });
  await send(a, copy);
  expect(a.events.get(calendar_id)?.size).toBe(2);
  expect(a.mail).toHaveLength(1);
});

test('a guest replies alone and a fresh list keeps changes made by others', async () => {
  const a = new InventedGoogle();
  const other = {
    email: 'other@example.org',
    responseStatus: 'tentative',
    comment: 'By train',
    additionalGuests: 2,
  };
  const me = { email: calendar_id, self: true, responseStatus: 'needsAction' };
  a.put({ ...lunch, attendees: [me, other] });
  for (const answer of ['yes', 'maybe', 'no'] as const) {
    expect(
      await send(a, { is: 'answer', outside, key: answer, answer, message: 'On site' }),
    ).toMatchObject({ now: { event: { my_answer: answer } } });
    const body = row(a.mail.at(-1)?.input.event);
    expect(body.attendeesOmitted).toBe(true);
    expect(body.attendees).toMatchObject([{ email: calendar_id, comment: 'On site' }]);
  }
  const add: Step = {
    is: 'change',
    outside,
    key: 'invite',
    version: null,
    before: { guests: [] },
    after: { guests: [guest] },
  };
  await send(a, add);
  expect(rows(row(a.mail.at(-1)?.input.event).attendees)).toEqual([
    expect.objectContaining({ responseStatus: 'declined' }),
    other,
    expect.objectContaining({ email: guest.contact_address, optional: true }),
  ]);
  a.put({ ...lunch, attendees: [me], guestsCanSeeOtherGuests: false });
  expect(await send(a, add)).toMatchObject({ is: 'refused' });
  expect(a.mail).toHaveLength(4);
});

test('edits preserve unrelated fields, clear old time forms and remove only Meet', async () => {
  const a = new InventedGoogle();
  const link = { is: 'of_service', link: null } as const;
  const settings = { change: true, invite: false, see_guests: false };
  const reminders = {
    are: 'own',
    reminders: [0, 5, 10, 15, 40320].map((minutes_before) => ({ minutes_before, by_mail: false })),
  } as const;
  const created = await send(a, {
    ...make,
    fields: {
      ...fields,
      call: link,
      guests_can: settings,
      reminders,
      busy: false,
      visibility: 'private',
    },
  });
  if (created.is !== 'done' || created.now?.is !== 'event') throw Error('Missing event');
  const event = created.now.event;
  expect(event).toMatchObject({
    call: { link: expect.stringMatching(/^https:/) },
    guests_can: settings,
    reminders,
    busy: false,
    visibility: 'private',
  });
  const whole = { is: 'whole_days', first: '2027-01-13', until: '2027-01-14' } as const;
  const change: Step = {
    is: 'change',
    outside: event.outside,
    key: 'new',
    version: event.version,
    before: { call: event.call, when, busy: false, visibility: 'private' },
    after: { call: null, when: whole, busy: true, visibility: 'public' },
  };
  expect(await send(a, change)).toMatchObject({
    now: { event: { when: whole, call: null, busy: true, visibility: 'public' } },
  });
  const body = row(a.mail.at(-1)?.input.event);
  expect(body).toMatchObject({
    conferenceData: null,
    start: { date: whole.first, dateTime: null },
  });
  expect(body).not.toHaveProperty('summary');
  expect(body).not.toHaveProperty('colorId');
  expect(await send(a, change)).toMatchObject({ is: 'changed_since' });
  await send(a, { ...change, version: null, before: { when: whole }, after: { when } });
  expect(row(a.mail.at(-1)?.input.event).start).toMatchObject({ date: null });
  a.add_calendar({ id: 'club' });
  expect(
    await send(a, { is: 'move', outside: event.outside, to_calendar_id: 'club', key: 'move' }),
  ).toMatchObject({ now: { event: { outside: { calendar_id: 'club' } } } });
  a.put({
    ...lunch,
    conferenceData: {
      conferenceSolution: { key: { type: 'addOn' } },
      entryPoints: [{ entryPointType: 'video', uri: 'https://example.org/call' }],
    },
  });
  const count = a.mail.length;
  expect(await send(a, { ...change, outside, version: null, after: { call: null } })).toMatchObject(
    { now: { event: { call: { is: 'other' } } } },
  );
  expect(a.mail).toHaveLength(count);
  expect(
    await send(a, {
      ...make,
      key: 'six',
      fields: {
        ...fields,
        reminders: { are: 'own', reminders: [...reminders.reminders, reminders.reminders[0]!] },
      },
    }),
  ).toMatchObject({ is: 'refused' });
});

test('out of office declines with a message only on a timed main calendar event', async () => {
  const a = new InventedGoogle();
  a.add_calendar({ id: 'club' });
  const kind = {
    is: 'out_of_office',
    declines: 'new',
    message: 'Back Friday',
    since: null,
  } as const;
  const away = { ...make, fields: { ...fields, kind } };
  expect(await send(a, { ...away, calendar_id: 'club' })).toMatchObject({ is: 'refused' });
  expect(await send(a, { ...away, fields: { ...away.fields, guests: [guest] } })).toMatchObject({
    is: 'refused',
  });
  expect(
    await send(a, {
      ...away,
      fields: {
        ...away.fields,
        when: { is: 'whole_days', first: '2027-01-13', until: '2027-01-14' },
      },
    }),
  ).toMatchObject({ is: 'refused' });
  expect(await send(a, away)).toMatchObject({
    now: { event: { kind, busy: true, reminders: { are: 'usual' } } },
  });
  expect(row(a.mail[0]?.input.event)).toMatchObject({
    eventType: 'outOfOffice',
    outOfOfficeProperties: {
      declineMessage: 'Back Friday',
      autoDeclineMode: 'declineOnlyNewConflictingInvitations',
    },
  });
});

test('a moved occurrence keeps its original start and a lone invitation survives', async () => {
  const a = new InventedGoogle();
  const rule = ['RRULE:FREQ=WEEKLY;COUNT=5'];
  const start = '2027-01-19T11:00:00Z';
  const attendees = [{ email: calendar_id, self: true, responseStatus: 'needsAction' }];
  a.put({ ...lunch, recurrence: rule, attendees });
  a.put({
    ...lunch,
    id: 'away',
    attendees,
    recurringEventId: 'lunch',
    originalStartTime: { dateTime: start },
    start: { dateTime: '2028-07-01T10:00:00Z' },
    end: { dateTime: '2028-07-01T11:00:00Z' },
  });
  a.put({
    id: 'removed',
    recurringEventId: 'lunch',
    originalStartTime: { date: '2027-01-26' },
    status: 'cancelled',
  });
  a.put({
    ...lunch,
    id: 'alone',
    recurringEventId: 'invisible',
    originalStartTime: { dateTime: start },
  });
  expect(await changes(a, { is: 'everything' })).toMatchObject({
    found: [
      { event: { rule } },
      { event: { outside: { day: start } } },
      { is: 'deleted', outside: { day: '2027-01-26' } },
      { event: { outside: { event_id: 'alone', day: null }, day_alone: start } },
    ],
  });
  const one = { ...outside, day: start };
  expect(await google.find(a, one)).toMatchObject({
    is: 'yes',
    now: { event: { when: { start: { at: '2028-07-01T10:00:00Z' } } } },
  });
  expect(
    await send(a, {
      is: 'change',
      outside: one,
      key: 'one',
      before: { when: fields.when },
      after: { when },
      version: null,
    }),
  ).toMatchObject({ now: { event: { outside: one, when } } });
  await send(a, { is: 'answer', outside: one, key: 'occurrence', answer: 'yes', message: null });
  await send(a, { is: 'answer', outside, key: 'series', answer: 'maybe', message: null });
  expect(await google.find(a, one)).toMatchObject({ now: { event: { my_answer: 'yes' } } });
  expect(await google.find(a, outside)).toMatchObject({ now: { event: { my_answer: 'maybe' } } });
  const days = await google.their_days(a, { calendar_id, event_id: 'lunch', dates });
  expect(days).toEqual({ is: 'done', days: new Map([[start, when]]) });
  const end = ['RRULE:FREQ=WEEKLY;UNTIL=20270119T105959Z'];
  expect(
    await send(a, {
      is: 'change',
      outside,
      key: 'end',
      before: { rule },
      after: { rule: end },
      version: null,
    }),
  ).toMatchObject({ now: { event: { rule: end } } });
  expect(await send(a, { ...make, fields: { ...fields, rule } })).toMatchObject({
    now: { event: { rule, outside: { event_id: expect.not.stringMatching(/^lunch$/) } } },
  });
  expect(await send(a, { is: 'delete', outside: one, key: 'remove', version: null })).toEqual({
    is: 'done',
    now: { is: 'deleted', outside: one },
  });
  expect(await google.find(a, one)).toEqual({ is: 'no' });
});

test('a lost confirmation, a stale version, a spent limit and a refusal have distinct outcomes', async () => {
  const a = new InventedGoogle();
  const current = a.put(lunch);
  const edit: Step = {
    is: 'change',
    outside,
    key: 'patch',
    version: String(current.etag),
    before: { title: 'Lunch' },
    after: { title: 'Dinner' },
  };
  a.before = ({ tool }) =>
    tool === 'patch_event' ? failed('precondition', 'Version changed', 412) : undefined;
  expect(await send(a, edit)).toMatchObject({ is: 'changed_since' });
  a.before = ({ tool }) => {
    if (tool === 'patch_event') {
      a.before = undefined;
      return failed('precondition', 'Try again', 412);
    }
  };
  expect(await send(a, { ...edit, version: null })).toMatchObject({ is: 'done' });
  for (const [reason, expected] of [
    ['rateLimitExceeded', 'try_later'],
    ['authError', 'signed_out'],
    ['forbidden', 'refused'],
  ]) {
    a.before = () => failed('denied', reason, 403, { 'retry-after': '20' });
    expect((await changes(a, { is: 'everything' })).is).toBe(expected);
  }
  a.before = () => failed('other', 'Unknown', 418);
  expect((await changes(a, { is: 'everything' })).is).toBe('try_later');
  a.before = ({ tool }) => (tool === 'create_event' ? failed('other', 'Unknown', 418) : undefined);
  expect((await send(a, make)).is).toBe('refused');
  a.before = ({ tool }) =>
    tool === 'create_event' ? failed('exists', 'Already there', 409) : undefined;
  expect(await send(a, make)).toEqual({ is: 'done', now: null });
  a.before = undefined;
  a.after_write = () => {
    a.before = () => failed('other', 'Offline', 503);
  };
  expect(
    await send(a, { ...make, fields: { ...fields, call: { is: 'of_service', link: null } } }),
  ).toMatchObject({ is: 'done' });
  expect(a.mail).toHaveLength(2);
});
