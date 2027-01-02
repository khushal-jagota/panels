/** The copy at home with our parts for Google and Outlook and the real Connections. Google and
 * Microsoft are invented. */
import { afterEach, expect, test, vi } from 'vitest';
import { BY_PERSON, PERSON, test_home } from '../testing/home.ts';
import { google } from '../services/google/index.ts';
import { InventedGoogle } from '../services/google/invented.ts';
import { outlook } from '../services/outlook/index.ts';
import { calendar_services } from '../services/index.ts';

afterEach(() => void vi.useRealTimers());
const at = (day: string, clock: string) => ({
  ...{ dateTime: `${day}T${clock}:00Z`, timeZone: 'Europe/London' },
});
const timed = (id: string, day: string, more: object = {}) => ({
  ...{ id, iCalUID: `${id}@example.org`, summary: id, status: 'confirmed' },
  ...{ start: at(day, '09:00'), end: at(day, '10:00'), ...more },
});

// Risk: each part passes with its own invented other half, and together they read nothing: a tool
// that the approval does not name, a mark that does not come back, or a day without its series.
test('two Google accounts come in through Connections, and a change follows', async () => {
  const home = test_home(2);
  calendar_services.set('googlecalendar', google);
  const [alex, ben] = ['alex@example.org', 'ben@example.org'].map((address) => {
    const account = new InventedGoogle(address);
    account.page_size = 2;
    home.google_accounts.set(address, account);
    return account;
  }) as [InventedGoogle, InventedGoogle];
  alex.put(timed('Wedding', '1995-06-10'));
  alex.put(timed('Run', '2027-01-05', { recurrence: ['RRULE:FREQ=WEEKLY'] }));
  const moved = {
    recurringEventId: 'Run',
    originalStartTime: at('2027-01-19', '09:00'),
  };
  alex.put(timed('Run_20270119T090000Z', '2027-01-20', { summary: 'Run, moved', ...moved }));
  ben.put(timed('Lunch', '2027-01-12', { iCalUID: 'shared@example.org' }));
  alex.put(timed('Lunch too', '2027-01-12', { iCalUID: 'shared@example.org' }));
  for (const { own_address } of [alex, ben]) await home.connect('googlecalendar', own_address);
  home.events.opened(BY_PERSON);
  await home.events.settled();

  const days = (from: string, until: string) =>
    home.events.days(PERSON, {
      ...{ dates: { from, until }, time_zone: 'Europe/London', calendar_ids: null },
    }).events;
  const shown = (from: string, until: string) =>
    days(from, until).map(({ title, on_screen }) => `${on_screen!.start.slice(0, 10)} ${title}`);
  expect(home.events.setup(PERSON).accounts.map(({ state }) => state)).toEqual([
    { is: 'ready' },
    { is: 'ready' },
  ]);
  const january = ['2027-01-12 Lunch', '2027-01-12 Lunch too', '2027-01-12 Run'];
  const moved_day = '2027-01-20 Run, moved';
  expect(shown('2027-01-11', '2027-01-26').toSorted()).toEqual([...january, moved_day]);
  expect(shown('1995-06-01', '1995-07-01')).toEqual(['1995-06-10 Wedding']);
  expect(shown('2060-01-05', '2060-01-12')).toEqual(['2060-01-06 Run']);
  const [lunch, other] = ['Lunch', 'Lunch too'].map((title) =>
    days('2027-01-12', '2027-01-13').find((one) => one.title === title)!,
  );
  const opened = home.events.event(PERSON, {
    ...{ event_id: lunch!.event_id, day: null, time_zone: 'Europe/London' },
  });
  expect(opened).toMatchObject({ event: { copies: [{ event_id: other!.event_id }] } });

  const from = alex.calls.length;
  alex.put(timed('Lunch too', '2027-01-13', { iCalUID: 'shared@example.org' }));
  await home.wait(15);
  expect(shown('2027-01-13', '2027-01-14')).toEqual(['2027-01-13 Lunch too']);
  // Only what changed since the last look.
  expect(alex.calls.slice(from).map(({ tool }) => tool)).toEqual(['list_events']);
  expect(alex.calls[from]!.input).toHaveProperty('syncToken');
});

// Risk: as for Google. Outlook also follows only the dates near today, names a series by its days,
// and hides the id of a Google meeting in its own.
test('an Outlook account comes in through Connections, also an event of 1995', async () => {
  const home = test_home(1);
  calendar_services.set('outlook_calendar', outlook);
  const utc = (dateTime: string) => ({ dateTime, timeZone: 'UTC' });
  const row = (id: string, day: string, more: object = {}) => ({
    ...{ id, iCalUId: id, subject: id, changeKey: `${id} 1`, type: 'singleInstance' },
    ...{ start: utc(`${day}T09:00:00`), end: utc(`${day}T10:00:00`), isOrganizer: true },
    ...{ originalStartTimeZone: 'GMT Standard Time', ...more },
  });
  const weekly = {
    pattern: { type: 'weekly', interval: 1, daysOfWeek: ['tuesday'] },
    range: { type: 'noEnd', startDate: '2027-01-05' },
  };
  const events = new Map<string, ReturnType<typeof row>>();
  const put = (one: ReturnType<typeof row>) => void events.set(one.id, one);
  put(row('Wedding', '1995-06-10'));
  put(row('Lunch', '2027-01-12'));
  put(
    row('Run', '2027-01-05', {
      ...{ type: 'seriesMaster', recurrence: weekly },
      ...{ cancelledOccurrences: ['OID.Run.2027-01-19'], exceptionOccurrences: [] },
    }),
  );
  const team_events = ['2027-01-12'];
  const asked: string[] = [];
  const team = { id: 'team', name: 'Team', isDefaultCalendar: false, canEdit: true };
  const calendar = { id: 'work', name: 'Calendar', isDefaultCalendar: true, canEdit: true };
  home.outlook_accounts.set('lee@harbour.example', (endpoint, query) => {
    asked.push(endpoint);
    const [, event] = /^\/me\/events\/(\w+)$/.exec(endpoint) ?? [];
    const team_day = () =>
      row('Team', team_events[0]!, { subject: 'Team day', changeKey: team_events[0] });
    if (event) return event === 'Team' ? team_day() : events.get(event);
    if (endpoint === '/me/calendars') return { value: [calendar, team] };
    if (endpoint === '/me/calendars/work') return calendar;
    if (endpoint === '/me/calendars/team') return team;
    const { startDateTime: from, endDateTime: until } = query;
    if (endpoint === '/me/calendars/team/calendarView')
      return {
        value: [team_day()].filter(
          ({ start }) => start.dateTime >= from! && start.dateTime < until!,
        ),
      };
    const there = [...events.values()].filter(
      ({ type, start, end }) =>
        !from || (start.dateTime < until! && (type === 'seriesMaster' || end.dateTime > from)),
    );
    if (endpoint === '/me/calendars/work/calendarView') return { value: there };
    if (endpoint !== '/me/calendarView/delta') throw new Error(`unexpected ${endpoint}`);
    const mark = 'https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=1';
    return { value: from ? there : [...events.values()].slice(-1), '@odata.deltaLink': mark };
  });
  await home.connect('outlook_calendar', 'lee@harbour.example');
  home.events.opened(BY_PERSON);
  await home.events.settled();

  const shown = (from: string, until: string) => {
    const { events: days, not_read } = home.events.days(PERSON, {
      ...{ dates: { from, until }, time_zone: 'Europe/London', calendar_ids: null },
    });
    const titles = days.map(({ title, on_screen }) => `${on_screen!.start} ${title}`);
    return { titles: titles.toSorted(), not_read: not_read.length };
  };
  expect(home.events.setup(PERSON).accounts).toMatchObject([{ state: { is: 'ready' } }]);
  expect(shown('2027-01-11', '2027-01-27')).toEqual({
    titles: [
      '2027-01-12T09:00 Lunch',
      '2027-01-12T09:00 Run',
      '2027-01-12T09:00 Team day',
      '2027-01-26T09:00 Run',
    ],
    not_read: 0,
  });
  expect(shown('1995-06-01', '1995-07-01')).toEqual({ titles: [], not_read: 2 });
  await home.events.settled();
  expect(shown('1995-06-01', '1995-07-01')).toEqual({
    titles: ['1995-06-10T10:00 Wedding'],
    not_read: 0,
  });

  asked.length = 0;
  events.delete('Lunch');
  team_events[0] = '2027-01-14';
  put(row('Lunch', '2027-01-13', { changeKey: 'Lunch 2' }));
  await home.wait(15);
  expect(shown('2027-01-13', '2027-01-14').titles).toEqual(['2027-01-13T09:00 Lunch']);
  expect(asked).toContain('/me/calendarView/delta');
  expect(asked).not.toContain('/me/events/Run');
  // The second calendar has no mark that lasts, and it follows as fast as the first.
  expect(shown('2027-01-14', '2027-01-15').titles).toEqual(['2027-01-14T09:00 Team day']);

  // The rule of a series is known, so its days show before the answer for these dates comes.
  expect(shown('2060-01-05', '2060-01-12')).toEqual({
    titles: ['2060-01-06T09:00 Run'],
    not_read: 2,
  });
  await home.events.settled();
});
