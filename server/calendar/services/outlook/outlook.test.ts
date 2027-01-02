import { calendar_services } from '../index.ts';
import { is_listed_read } from '../../../connections/permissions/logic/built_in_scripts.ts';
import { test, expect } from 'vitest';
import { outlook, prepare_replacement, replacement_steps } from './index.ts';
import { InventedOutlook, LostReply } from './invented.ts';
import type { ServiceEvent, Step } from '../contracts.ts';
import { prop } from './graph.ts';
import { recurrence, rule } from './rules.ts';
import { outlook_changes } from '../../../connections/connector/outlook_calendar.ts';
import { tool_choice } from '../../../connections/permissions/logic/choices.ts';
import { tool_label } from '../../../connections/cards/logic/card_words.ts';

const clock = (dateTime: string) => ({ dateTime, timeZone: 'UTC' });
const event = {
  id: 'a',
  changeKey: 'first',
  isOrganizer: true,
  subject: 'Review',
  start: clock('2027-01-04T15:00:00'),
  end: clock('2027-01-04T16:00:00'),
  originalStartTimeZone: 'Eastern Standard Time',
  createdDateTime: '2026-12-24T18:00:00Z',
};
const outside = { calendar_id: 'work', event_id: 'a', day: null };
const work = {
  id: 'work',
  name: 'Studio',
  isDefaultCalendar: true,
  allowedOnlineMeetingProviders: ['teamsForBusiness'],
};
const link = 'https://teams.microsoft.com/l/meetup-join/invented';
const block = '<div class="me-email-text"><a href="' + link + '">Join</a><p>Dial 1234</p></div>';
const online = {
  ...event,
  isOnlineMeeting: true,
  onlineMeeting: { joinUrl: link },
  body: { contentType: 'html', content: '<p>First</p>' + block },
  location: { displayName: 'Microsoft Teams Meeting' },
};
const repeat = {
  pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] },
  range: { type: 'noEnd', startDate: '2027-01-04' },
};
const series = { ...online, type: 'seriesMaster', recurrence: repeat };
const moved = {
  ...online,
  id: 'moved',
  originalStart: '2027-01-11T15:00:00Z',
  start: clock('2027-06-01T14:00:00'),
  end: clock('2027-06-01T15:00:00'),
};
const detail = {
  changeKey: 'first',
  exceptionOccurrences: [{ id: 'moved' }],
  cancelledOccurrences: ['OID.a.2027-01-18'],
};
async function read(row: object = event): Promise<ServiceEvent> {
  const found = await outlook.find(new InventedOutlook().reply('get_event', row), outside);
  if (found.is !== 'yes' || found.now.is !== 'event') throw Error('Missing invented event');
  return found.now.event;
}
test('a calendar creation with a lost reply finds its own key and every calendar permission follows the account', async () => {
  const s = new InventedOutlook()
    .reply('list_calendars', { value: [] }, { value: [work] })
    .reply('create_calendar', new LostReply(null));
  const make = { is: 'make', key: "r'1", name: 'Studio' } as const;
  expect(await outlook.set_calendar(s, make)).toEqual({ is: 'cannot_tell' });
  expect(await outlook.set_calendar(s, make)).toMatchObject({
    is: 'done',
    calendar: { outside_id: 'work', makes_calls: 'Teams' },
  });
  expect(s.calls[1].input.body).toMatchObject({
    singleValueExtendedProperties: [{ value: make.key }],
  });
  expect(s.calls[2].input.query).toMatchObject({ $filter: expect.stringContaining("r''1") });
  expect(s.calls).toHaveLength(3);
  expect(outlook_changes).toHaveLength(6);
  for (const op of outlook_changes) {
    const target = { name: op.tool, effect: op.effect };
    expect(op.effect).not.toBe('read');
    expect(tool_label('outlook_calendar', op.tool)).not.toMatch(/acl/i);
    expect(tool_choice({ permission: 'custom', custom_base: 'none', choices: {} }, target)).toBe(
      'allow',
    );
    expect(tool_choice({ permission: 'changes', custom_base: null, choices: {} }, target)).toBe(
      'ask',
    );
    expect(
      tool_choice(
        { permission: 'custom', custom_base: 'none', choices: { [op.tool]: 'off' } },
        target,
      ),
    ).toBe('off');
  }
});
test('a main calendar shrinks timed out pages, isolates a broken event and starts over after a stale mark', async () => {
  const s = new InventedOutlook()
    .reply('get_calendar', work)
    .reply(
      'list_calendar_view',
      { value: [] },
      ...Array(4).fill(new LostReply(504)),
      { value: [{ id: 'bad' }, event], '@odata.deltaLink': 'mark' },
      new LostReply(410),
    )
    .reply('get_event', event, { id: 'bad' });
  const base = { calendar_id: 'work', access: 'own' } as const;
  const first = await outlook.changed_since(s, { ...base, what: { is: 'everything' } });
  if (first.is !== 'part') throw Error('Missing first page');
  const end = await outlook.changed_since(s, {
    ...base,
    what: { is: 'next_part', next: first.next },
  });
  if (end.is !== 'complete' || !end.mark) throw Error('Missing mark');
  expect(end.found.map((i) => i.is)).toEqual(['event', 'unreadable']);
  expect(s.calls.filter((c) => c.tool === 'list_calendar_view').at(-1)?.input).toMatchObject({
    size: 50,
    delta: true,
  });
  expect(
    await outlook.changed_since(s, { ...base, what: { is: 'since', mark: end.mark.mark } }),
  ).toEqual({ is: 'mark_too_old' });
});
test('a custom zone falls back to the returned clock and the original invitation UID matches another provider', async () => {
  const value = Buffer.concat([
    Buffer.from('040000008200e00074c5b7101a82e008', 'hex'),
    Buffer.alloc(24),
    Buffer.from('vCal-Uid'),
    Buffer.alloc(4),
    Buffer.from('invite@harbour.example\0'),
  ]).toString('hex');
  const got = await read({ ...event, iCalUId: value, originalEndTimeZone: 'old app' });
  expect(got.shared_uid).toBe('invite@harbour.example');
  expect(got.when).toMatchObject({
    start: { time_zone: 'America/New_York' },
    end: { time_zone: 'UTC' },
  });
  const r = recurrence(['RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270309T130000Z'], got.when)!;
  expect(r.range.endDate).toBe('2027-03-08');
  expect(rule(r, got.when)).toEqual(['RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270309T045959Z']);
  expect(() => recurrence(['RRULE:FREQ=MONTHLY;BYMONTHDAY=1,2'], got.when)).toThrow();
});
test('a repeated event creation finds the first write, keeps the nearest reminder in Outlook and the rest at home', async () => {
  const source = await read();
  const reminders = [45, 15, 30, 60, 90].map((minutes_before) => ({
    minutes_before,
    by_mail: false,
  }));
  const kind = {
    is: 'out_of_office',
    declines: 'new',
    message: 'Back soon',
    since: '2027-01-02T12:00:00Z',
  } as const;
  const make: Step = {
    is: 'make',
    calendar_id: 'work',
    key: 'once',
    fields: { ...source, kind, reminders: { are: 'own', reminders } },
  };
  const s = new InventedOutlook()
    .reply('list_events', { value: [] }, { value: [event] })
    .reply('create_event', new LostReply(null));
  expect(await outlook.send(s, make)).toEqual({ is: 'cannot_tell' });
  const body = s.calls[1].input.body as typeof event & { singleValueExtendedProperties: unknown[] };
  expect(body).toMatchObject({
    transactionId: 'once',
    isReminderOn: true,
    reminderMinutesBeforeStart: 15,
    showAs: 'oof',
  });
  expect(body).not.toHaveProperty('categories');
  expect(body.singleValueExtendedProperties).toContainEqual({
    id: prop('CalendarRequest'),
    value: 'once',
  });
  s.reply('get_event', { ...event, ...body, reminderMinutesBeforeStart: 10 });
  expect(await outlook.send(s, make)).toMatchObject({
    is: 'done',
    now: {
      event: {
        kind,
        reminders: {
          reminders: [10, 30, 45, 60, 90].map((minutes_before) => ({
            minutes_before,
            by_mail: false,
          })),
        },
      },
    },
  });
  expect(s.calls.filter((c) => c.tool === 'create_event')).toHaveLength(1);
  expect((await read({ ...event, showAs: 'oof' })).kind).toMatchObject({ declines: 'none' });
});
test('a decline goes only to the moved day, and a lost answer cannot authorize a second message', async () => {
  const step: Step = {
    key: 'one',
    is: 'answer',
    answer: 'no',
    message: 'Away',
    outside: { ...outside, day: moved.originalStart },
  };
  for (const [status, result] of [
    [401, 'signed_out'],
    [429, 'try_later'],
    [503, 'cannot_tell'],
    [400, 'cannot_tell'],
  ] as const) {
    const s = new InventedOutlook()
      .reply('get_event', series, detail, { ...moved, isOrganizer: false })
      .reply('decline_event', new LostReply(status));
    expect((await outlook.send(s, step)).is).toBe(result);
    expect(s.calls.at(-1)).toMatchObject({
      tool: 'decline_event',
      input: { eventId: 'moved', body: { sendResponse: true, comment: 'Away' } },
    });
  }
});
test('notes preserve the meeting block and a version race leaves the other edit intact', async () => {
  const s = new InventedOutlook()
    .reply(
      'get_event',
      online,
      { ...online, changeKey: 'next' },
      { ...online, body: { contentType: 'html', content: 'unclear' } },
    )
    .reply('update_event', new LostReply(412));
  const edit: Step = {
    key: 'edit',
    is: 'change',
    outside,
    version: 'W/"first"',
    before: { notes: 'First' },
    after: { notes: 'New\nline' },
  };
  expect(await outlook.send(s, edit)).toMatchObject({
    is: 'changed_since',
    now: { event: { version: 'W/"next"' } },
  });
  expect(s.calls[1].input).toMatchObject({
    ifMatch: edit.version,
    body: { body: { content: '<p>New<br>\nline</p>\n' + block } },
  });
  expect((await outlook.send(s, edit)).is).toBe('refused');
  expect(s.calls.filter((c) => c.tool === 'update_event')).toHaveLength(1);
});
test('the organizer replaces the meeting and every exception before a final checked delete', async () => {
  const s = new InventedOutlook().reply('get_event', series, detail, moved, series, detail, {
    ...moved,
    changeKey: 'changed',
  });
  const plan = await prepare_replacement(s, outside, 'act');
  if (plan.is !== 'ready') throw Error('Missing replacement');
  expect(plan.make.fields).toMatchObject({ call: null, place: '', notes: 'First' });
  const steps = replacement_steps(plan, { ...outside, event_id: 'new' });
  expect(steps).toMatchObject([
    {
      is: 'change',
      outside: { event_id: 'new', day: moved.originalStart },
      after: { when: { is: 'times' } },
    },
    { is: 'delete', outside: { event_id: 'new', day: '2027-01-18T15:00:00Z' } },
    { is: 'delete', outside, version: expect.any(String) },
  ]);
  expect((await outlook.send(s, steps[2])).is).toBe('changed_since');
  expect(s.calls.every((c) => c.tool === 'get_event')).toBe(true);
});
test('secondary calendars reread a range, and explicit dates work long before the first import', async () => {
  const q = { calendar_id: 'two', access: 'see' } as const;
  const s = new InventedOutlook()
    .reply('get_calendar', { id: 'two', isDefaultCalendar: false })
    .reply('list_calendar_view', { value: [] }, { value: [] }, { value: [{ id: 'moved' }] })
    .reply('get_event', { ...moved, seriesMasterId: 'a' }, series, detail, moved);
  const start = await outlook.changed_since(s, { ...q, what: { is: 'everything' } });
  if (start.is !== 'part') throw Error('Missing start');
  const end = await outlook.changed_since(s, { ...q, what: { is: 'next_part', next: start.next } });
  if (end.is !== 'complete' || !end.mark) throw Error('Missing range');
  expect(
    await outlook.changed_since(s, { ...q, what: { is: 'since', mark: end.mark.mark } }),
  ).toEqual({ is: 'mark_too_old' });
  expect(
    await outlook.changed_since(s, {
      ...q,
      what: { is: 'dates', dates: { from: '1990-01-01', until: '2030-01-01' } },
    }),
  ).toMatchObject({
    is: 'complete',
    mark: null,
    found: [{ is: 'series_with_days', changed: [{ outside: { day: moved.originalStart } }] }],
  });
  expect(s.calls[3].input).toMatchObject({
    delta: false,
    query: { startDateTime: '1990-01-01T00:00:00Z' },
  });
});
test('availability distinguishes invisible guests and reads more than one batch', async () => {
  const addresses = Array.from({ length: 21 }, (_, i) => 'person' + i + '@harbour.example');
  const s = new InventedOutlook().reply(
    'get_schedule',
    { value: [{ scheduleId: addresses[0], scheduleItems: [{ ...event, status: 'busy' }] }] },
    { value: [{ scheduleId: addresses[20], scheduleItems: [] }] },
  );
  const result = await outlook.busy(s, {
    contact_addresses: addresses,
    range: { from: '2027-01-04T00:00:00Z', until: '2027-01-05T00:00:00Z' },
  });
  if (result.is !== 'done') throw Error('Missing busy times');
  expect(result.people.get(addresses[0])).toMatchObject({
    busy: [{ from: '2027-01-04T15:00:00Z' }],
  });
  expect(result.people.get(addresses[1])).toEqual({ is: 'cannot_see' });
  expect(result.people.get(addresses[20])).toEqual({ is: 'seen', busy: [] });
});
test('the nightly comparison keeps a moved day by original date and omits the canceled one', async () => {
  const s = new InventedOutlook()
    .reply('get_event', series, detail, moved)
    .reply('list_events', { value: [] });
  const result = await outlook.their_days(s, {
    calendar_id: 'work',
    event_id: 'a',
    dates: { from: '2027-01-11', until: '2027-01-19' },
  });
  if (result.is !== 'done') throw Error('Missing dates');
  expect([...result.days.keys()]).toEqual([moved.originalStart]);
  expect(result.days.get(moved.originalStart)).toMatchObject({
    start: { at: '2027-06-01T14:00:00Z' },
  });
});
test('a guest-only change preserves each Outlook address and status without sending other fields', async () => {
  const guest = {
    type: 'required',
    emailAddress: { name: 'Kai', address: 'kai@harbour.example' },
    status: { response: 'accepted', time: '2026-12-24T09:00:00Z' },
  };
  const row = { ...event, attendees: [guest] };
  const source = await read(row);
  const s = new InventedOutlook().reply('get_event', row, row).reply('update_event', row);
  await outlook.send(s, {
    is: 'change',
    outside,
    key: 'invite',
    version: source.version,
    before: { guests: source.guests },
    after: { guests: [{ ...source.guests[0], optional: true }] },
  });
  expect(s.calls[1].input.body).toEqual({ attendees: [{ ...guest, type: 'optional' }] });
});
test('the approved home reads every account through the registry but cannot write with a read approval', async () => {
  const service = calendar_services.get('outlook_calendar')!;
  for (const id of ['one', 'two']) {
    const s = new InventedOutlook().reply(
      'list_calendars',
      { value: [{ ...work, id }], '@odata.nextLink': 'next' },
      { value: [{ id: id + '-shared', name: 'Shared' }] },
    );
    expect(await service.calendars(s)).toMatchObject({
      is: 'done',
      calendars: [
        { outside_id: id, main: true, usual_reminders: [{ minutes_before: 15 }] },
        { outside_id: id + '-shared', makes_calls: null },
      ],
    });
  }
  const allowed = (name: string) => is_listed_read('calendar', 'outlook_calendar', [name], {});
  expect(allowed('list_calendars')).toBe(true);
  expect(allowed('get_schedule')).toBe(true);
  for (const tool of [...outlook_changes.map((c) => c.tool), 'update_event', 'decline_event'])
    expect(allowed(tool)).toBe(false);
});
test('a calendar owner can change a share and take it back without changing another guest', async () => {
  const address = 'ana@harbour.example';
  const permission = { id: 'ana', emailAddress: { address }, role: 'read' };
  const s = new InventedOutlook()
    .reply(
      'get_calendar',
      work,
      { value: [] },
      work,
      { value: [permission] },
      work,
      { value: [{ ...permission, role: 'write' }] },
      work,
    )
    .reply('patch_calendar', work)
    .reply('create_acl_rule', permission)
    .reply('patch_acl_rule', permission)
    .reply('delete_acl_rule', null)
    .reply('delete_calendar', null);
  const calendar_id = 'work';
  await outlook.set_calendar(s, { is: 'rename', name: 'Reviews', calendar_id });
  for (const access of ['see', 'change', 'nothing'] as const) {
    expect(
      (
        await outlook.set_calendar(s, {
          is: 'share',
          access,
          calendar_id,
          contact_address: address,
        })
      ).is,
    ).toBe('done');
  }
  await outlook.set_calendar(s, { is: 'delete', calendar_id });
  expect(s.calls.filter((c) => c.tool !== 'get_calendar')).toMatchObject([
    { tool: 'patch_calendar', input: { body: { name: 'Reviews' } } },
    { tool: 'create_acl_rule', input: { body: { emailAddress: { address }, role: 'read' } } },
    { tool: 'patch_acl_rule', input: { permissionId: 'ana', body: { role: 'write' } } },
    { tool: 'delete_acl_rule', input: { permissionId: 'ana' } },
    { tool: 'delete_calendar', input: { calendarId: 'work' } },
  ]);
});
test('a Teams link can only be made where allowed and replaced by its organizer', async () => {
  const source = await read();
  const step: Step = {
    is: 'make',
    key: 'call',
    calendar_id: 'work',
    fields: { ...source, call: { is: 'of_service', link: null } },
  };
  const s = new InventedOutlook()
    .reply('get_calendar', { id: 'private' }, work)
    .reply('list_events', { value: [] }, { value: [] })
    .reply('create_event', online, { ...event, id: 'new' })
    .reply(
      'get_event',
      online,
      { ...online, isOrganizer: false },
      online,
      { ...event, id: 'new' },
      online,
    )
    .reply('delete_event', null);
  expect((await outlook.send(s, step)).is).toBe('refused');
  expect(await outlook.send(s, step)).toMatchObject({
    is: 'done',
    now: { event: { call: { link } } },
  });
  expect((await prepare_replacement(s, outside, 'guest')).is).toBe('refused');
  const plan = await prepare_replacement(s, outside, 'host');
  if (plan.is !== 'ready') throw Error('Missing plan');
  const made = await outlook.send(s, plan.make);
  if (made.is !== 'done' || made.now?.is !== 'event') throw Error('Missing replacement');
  const [end] = replacement_steps(plan, made.now.event.outside);
  expect((await outlook.send(s, end)).is).toBe('done');
  const creates = s.calls.filter((c) => c.tool === 'create_event');
  expect(creates[0].input.body).toMatchObject({
    onlineMeetingProvider: 'teamsForBusiness',
    isOnlineMeeting: true,
  });
  expect(creates[1].input.body).not.toHaveProperty('isOnlineMeeting');
  expect(s.calls.at(-1)).toMatchObject({
    tool: 'delete_event',
    input: { eventId: 'a', ifMatch: 'W/"first"' },
  });
});
