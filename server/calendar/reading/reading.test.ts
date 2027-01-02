/** How the copy follows a service. The service is invented, so this proves nothing of Google. */
import { afterEach, expect, test, vi } from 'vitest';
import type { Instant } from '../../shared/calendar.ts';
import type { By } from '../../things/index.ts';
import { BY_PERSON, PERSON, small_home } from '../testing/home.ts';
import { invented_calendar, invented_event } from '../testing/invented_service.ts';

afterEach(() => void vi.useRealTimers());
const TUESDAY: Instant = '2027-01-12T15:00:00Z';
const quiet = (word: 'warn' | 'error') => vi.spyOn(console, word).mockImplementation(() => {});

// Risk: a person waits for years of old events before today shows, or a stop starts all over.
test('the first import brings the nearest days first, and goes on after a stop', async () => {
  const home = await small_home(
    invented_calendar('work', { main: true }),
    invented_calendar('team'),
  );
  const { google, titles, state, events } = home;
  google.part_size = 1;
  google.put(
    invented_event('work', 'Old wedding', '1995-06-10T11:00:00Z'),
    invented_event('work', 'Older wedding', '1994-06-10T11:00:00Z'),
    invented_event('work', 'Today', TUESDAY),
    invented_event('team', 'Team today', TUESDAY),
    invented_event('team', 'Team in 2031', '2031-01-01T10:00:00Z'),
  );
  // Nothing is copied before the person opens the calendar.
  await home.wait(600);
  expect([google.asked, state()]).toEqual([[], { is: 'off' }]);

  const went_on = Promise.withResolvers<void>();
  const stands = Promise.withResolvers<void>();
  google.before_part = async (_, part) => {
    if (!google.asked.at(-1)!.endsWith('everything') || part !== 1) return;
    stands.resolve();
    await went_on.promise;
  };
  events.opened(BY_PERSON);
  await stands.promise;
  expect(google.asked.slice(0, 3)).toEqual(['list', 'work dates', 'team dates']);
  const today = ['2027-01-12T15:00 Team today', '2027-01-12T15:00 Today'];
  expect(titles('2027-01-12', '2027-01-13')).toEqual(today);
  expect(state()).toEqual({
    is: 'first_import',
    read: { from: '2027-01-05', until: '2027-02-16' },
  });
  const question = { time_zone: 'Europe/London', calendar_ids: null };
  const in_march = events.days(PERSON, {
    ...question,
    dates: { from: '2027-02-10', until: '2027-03-01' },
  });
  expect(in_march.not_read).toMatchObject([
    { from: '2027-02-16', until: '2027-03-01' },
    { from: '2027-02-16', until: '2027-03-01' },
  ]);
  // Nobody is free in time that the home did not read.
  const free = await events.free_times(PERSON, {
    ...{ contact_addresses: [], time_zone: 'Europe/London', minutes: 30, working_hours: null },
    dates: { from: '2027-02-15', until: '2027-02-18' },
  });
  expect(free.free).toEqual([{ from: '2027-02-15T00:00:00Z', until: '2027-02-16T00:00:00Z' }]);

  // The stop: what was read stays, and only the rest is asked again.
  const stopped = home.restart();
  went_on.resolve();
  await stopped;
  google.asked.length = 0;
  google.before_part = () => {};
  await home.wait(1);
  expect(google.asked.filter((one) => one.endsWith('dates'))).toEqual([]);
  expect(state()).toEqual({ is: 'ready' });
  expect(titles('1994-01-01', '1996-01-01')).toEqual([
    '1994-06-10T12:00 Older wedding',
    '1995-06-10T12:00 Old wedding',
  ]);
  // All of it is one act, and its last write says that nothing more comes.
  expect(new Set(home.acts.map(({ id }) => id)).size).toBe(1);
  expect(home.acts.map(({ more_comes }) => more_comes)).toEqual([
    true,
    true,
    true,
    true,
    true,
    undefined,
  ]);
  expect(home.acts[0]!.by.who).toEqual({ kind: 'outside', service: 'Google' });
});

// Risk: an open calendar shows an old time, or a quiet calendar wakes each open screen all day.
test('changes come every 15 seconds on a screen and every 5 minutes otherwise, and no news writes nothing', async () => {
  const home = await small_home(
    invented_calendar('work', { main: true }),
    invented_calendar('days off', { holds: 'holidays' }),
  );
  const { google, titles } = home;
  google.put(invented_event('work', 'Review', TUESDAY));
  await home.open();
  google.change(google.event('work', 'Review'), { title: 'Review at four' });
  await home.wait(14);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T15:00 Review']);
  await home.wait(1);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T15:00 Review at four']);

  home.writes = 0;
  google.asked.length = 0;
  for (let seconds = 15; seconds <= 90; seconds += 15) await home.wait(15);
  // The last word of the open calendar came 90 seconds ago, so it counts as closed.
  expect(google.asked.filter((one) => one === 'work since').length).toBe(4);
  await home.wait(200);
  expect(google.asked.filter((one) => one === 'work since').length).toBe(4);
  await home.wait(100);
  expect(google.asked.filter((one) => one === 'work since').length).toBe(5);
  expect(google.asked).not.toContain('days off since');
  expect(home.writes).toBe(0);
  // To open it again asks at once.
  await home.open();
  expect(google.asked.filter((one) => one === 'work since').length).toBe(6);
});

// Risk: a break in the middle, or a service that forgets a mark, takes real events away.
test('an event goes only when a whole answer does not have it', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, account_id, events } = home;
  google.put(
    invented_event('work', 'Stays', TUESDAY),
    invented_event('work', 'Goes', '2027-01-12T16:00:00Z'),
  );
  await home.open();
  const both = ['2027-01-12T15:00 Stays', '2027-01-12T16:00 Goes'];
  expect(titles('2027-01-12', '2027-01-13')).toEqual(both);

  // The service forgets its marks and the event, and its answer breaks after the first part.
  const id = { calendar_id: 'work', event_id: 'Goes', day: null };
  google.put({ is: 'deleted', outside: id }, invented_event('work', 'New', '2027-01-12T17:00:00Z'));
  [google.forgets_marks, google.part_size] = [true, 1];
  google.before_part = (_, part) => {
    if (part === 1) google.fails.set('work', { is: 'try_later', after_seconds: null });
  };
  await events.look_now(account_id, { by: null });
  await events.settled();
  expect(titles('2027-01-12', '2027-01-13')).toEqual(both);

  google.before_part = () => {};
  google.fails.clear();
  await home.wait(15);
  expect(titles('2027-01-12', '2027-01-13')).toEqual([
    '2027-01-12T15:00 Stays',
    '2027-01-12T17:00 New',
  ]);
});

// Risk: a deletion on the first page counts, although the second page never came. Gap: the test
// before breaks a whole reading, and this one a reading of what is new.
test('a deletion waits until the whole answer is there, and the retry then takes it', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, database } = home;
  google.put(invented_event('work', 'Meeting', TUESDAY));
  await home.open();
  const mark = () =>
    database.read((sql) => sql.get<{ mark: string }>('SELECT mark FROM calendar_calendars')!.mark);
  const old_mark = mark();
  const id = { calendar_id: 'work', event_id: 'Meeting', day: null };
  google.put({ is: 'deleted', outside: id }, invented_event('work', 'New', '2027-01-12T17:00:00Z'));
  google.part_size = 1;
  const parts: number[] = [];
  google.before_part = (_, part) => {
    parts.push(part);
    if (part === 1) google.fails.set('work', { is: 'try_later', after_seconds: null });
  };
  [google.asked.length, home.writes] = [0, 0];
  await home.wait(15);
  expect([google.asked, parts]).toEqual([['work since'], [0, 1]]);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T15:00 Meeting']);
  expect([mark(), home.writes]).toEqual([old_mark, 0]);

  google.before_part = () => {};
  google.fails.clear();
  await home.wait(15);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T17:00 New']);
  expect(google.asked).toEqual(['work since', 'work since']);
  expect(mark()).not.toBe(old_mark);
});

// Risk: one bad event or one bad calendar hides all others, or a short break shows as a fault.
test('what fails stays alone, and shows only when it lasts', async () => {
  quiet('error');
  const home = await small_home(
    invented_calendar('work', { main: true }),
    invented_calendar('team'),
  );
  const { google, titles, events, state } = home;
  google.put(
    invented_event('work', 'Good', TUESDAY),
    invented_event('work', 'Broken rule', TUESDAY, { rule: ['RRULE:FREQ=NEVER'] }),
    {
      is: 'unreadable',
      outside: { calendar_id: 'work', event_id: 'x', day: null },
      why: 'No time.',
    },
    invented_event('team', 'In the team', TUESDAY),
  );
  await home.open();
  expect(titles('2027-01-12', '2027-01-13')).toEqual([
    '2027-01-12T15:00 Good',
    '2027-01-12T15:00 In the team',
  ]);
  const [work, team] = [0, 1].map((at) => () => events.setup(PERSON).calendars[at]!);
  expect(work!()).toMatchObject({ events_left_out: 2, state: { is: 'ready' } });
  google.change(google.event('work', 'Broken rule'), { rule: [] });
  google.fails.set('team', { is: 'try_later', after_seconds: null });
  await home.wait(15);
  expect(work!().events_left_out).toBe(1);
  expect(team!().state).toEqual({ is: 'ready' });
  for (let time = 0; time < 4; time++) await home.wait(30);
  expect(team!().state).toMatchObject({ is: 'not_synced', since: '2027-01-12T10:42:15Z' });
  expect(state()).toEqual({ is: 'ready' });

  // All of them fail: then the account is not reached, and its calendars have no fault.
  google.fails.set('work', { is: 'try_later', after_seconds: null });
  for (let time = 0; time < 5; time++) await home.wait(300);
  expect(state()).toMatchObject({ is: 'not_reached' });
  expect(team!().state).toEqual({ is: 'ready' });
  google.fails.clear();
  await home.wait(300);
  expect([state(), team!().state]).toEqual([{ is: 'ready' }, { is: 'ready' }]);
});

// Risk: a copy stays after "off", a late answer brings it back, or old links die.
test('to turn an account off takes only our copy, and the same ids come back', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, events, database, account_id, connections } = home;
  google.put(invented_event('work', 'Review', TUESDAY));
  await home.open();
  const look = () =>
    events.days(PERSON, { dates: null, time_zone: 'Europe/London', calendar_ids: null }).events[0];
  const before = look()!;
  google.change(google.event('work', 'Review'), { title: 'Late' });
  google.before_part = () => {
    expect(events.set_up(BY_PERSON, { is: 'account_on', account_id, on: false }).is).toBe('done');
  };
  await events.look_now(account_id, { by: null });
  await events.settled();
  expect([titles('2027-01-12', '2027-01-13'), home.state()]).toEqual([[], { is: 'off' }]);
  const left = database.read((sql) =>
    ['events', 'copies', 'calendars', 'guests', 'accounts'].map((name) =>
      sql.get(`SELECT 1 FROM calendar_${name}`),
    ),
  );
  expect(left.every((row) => row === undefined)).toBe(true);
  expect(connections.accounts.show(account_id).scripts).toEqual([]);
  const question = { event_id: before.event_id, day: null, time_zone: 'Europe/London' };
  expect(events.event(PERSON, question)).toEqual({ is: 'gone' });
  // To open the calendar again is no second yes.
  google.before_part = () => {};
  await home.open();
  expect(home.state()).toEqual({ is: 'off' });

  events.set_up(BY_PERSON, { is: 'account_on', account_id, on: true });
  await events.settled();
  expect(look()).toMatchObject({
    title: 'Late',
    event_id: before.event_id,
    calendar_id: before.calendar_id,
  });
  expect(connections.accounts.show(account_id).scripts).toMatchObject([{ name: 'Calendar' }]);
});

// Risk: a series loses or doubles a day when the service tells of each day by itself.
test('a day of a series moves, goes, comes back and outlives its series', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, account_id, events } = home;
  const look = async () => {
    await events.look_now(account_id, { by: null });
    await events.settled();
    return titles('2027-01-11', '2027-02-01').map((one) => one.slice(5));
  };
  const series = invented_event('work', 'Run', '2027-01-12T09:00:00Z', {
    rule: ['RRULE:FREQ=WEEKLY'],
  });
  const [second, third] = ['2027-01-19T09:00:00Z', '2027-01-26T09:00:00Z'];
  const moved = invented_event('work', 'Run', '2027-01-20T10:00:00Z', { day: second! });
  const deleted = { calendar_id: 'work', event_id: 'Run', day: third! };
  // The days come before their series.
  google.put({ is: 'deleted', outside: deleted }, moved);
  await home.open();
  expect(await look()).toEqual(['01-20T10:00 Run']);
  google.put(series);
  expect(await look()).toEqual(['01-12T09:00 Run', '01-20T10:00 Run']);
  // The day follows the rule again: the service then tells of it with its old time.
  google.put(invented_event('work', 'Run', third!, { day: third!, version: 'back' }));
  google.change(google.event('work', 'Run', second!), { title: 'Run far' });
  expect(await look()).toEqual(['01-12T09:00 Run', '01-20T10:00 Run far', '01-26T09:00 Run']);
  google.change(google.event('work', 'Run'), { title: 'Walk' });
  expect(await look()).toEqual(['01-12T09:00 Walk', '01-20T10:00 Run far', '01-26T09:00 Run']);

  // The series goes, and one of its days is still there.
  google.put(
    { is: 'deleted', outside: { ...deleted, day: null } },
    invented_event('work', 'Run', '2027-01-20T10:00:00Z', { day: second!, version: 'alone' }),
  );
  expect(await look()).toEqual(['01-20T10:00 Run']);
  expect(google.asked.at(-1)).toBe('work everything');
  const [day] = events.days(PERSON, {
    ...{ dates: null, time_zone: 'Europe/London', calendar_ids: null },
  }).events;
  expect(day).toMatchObject({ day: second, repeats: 'day_alone' });
});

// Risk: one event in two calendars shows twice, or goes when only one of them lost it.
test('the same event in two calendars of an account is one event', async () => {
  const home = await small_home(
    invented_calendar('team', { access: 'see', followed: true }),
    invented_calendar('work', { main: true }),
  );
  const { google, events, account_id } = home;
  google.put(
    invented_event('team', 'Open day', TUESDAY),
    invented_event('work', 'Open day', TUESDAY),
  );
  await home.open();
  const look = () =>
    events.days(PERSON, { dates: null, time_zone: 'Europe/London', calendar_ids: null }).events;
  const names = new Map(events.setup(PERSON).calendars.map(({ id, name }) => [id, name]));
  const shown = look().map(({ calendar_id, other_calendar_ids }) =>
    [calendar_id, ...other_calendar_ids].map((id) => names.get(id)),
  );
  // Changes go to the calendar where the person can change something.
  expect(shown).toEqual([['work', 'team']]);
  const [before] = look();
  google.put({ is: 'deleted', outside: { calendar_id: 'work', event_id: 'Open day', day: null } });
  await events.look_now(account_id, { by: null });
  expect(look()).toMatchObject([{ event_id: before!.event_id, other_calendar_ids: [] }]);
  // The team calendar goes, and the event with it.
  google.calendars.shift();
  await events.look_now(account_id, { by: null });
  await events.settled();
  expect(look()).toEqual([]);
});

// Risk: what an agent did at the service looks as if somebody in Google did it.
test('a change that an agent made at the service is from this agent', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, events, account_id, acts } = home;
  google.put(invented_event('work', 'Review', TUESDAY), invented_event('work', 'Other', TUESDAY));
  await home.open();
  acts.length = 0;
  const agent: By = {
    who: { kind: 'agent', agent: { kind: 'manager', id: 'm_1' }, conversation_id: null },
    for_whom: null,
  };
  const input = { calendarId: 'work', eventId: 'Review' };
  const { agent: principal } = agent.who as Extract<By['who'], { kind: 'agent' }>;
  const asked = { account_id, input, agent: { principal, conversationId: null } };
  await events.agent_actions.around(asked, async () => {
    google.change(google.event('work', 'Review'), { title: 'Review, moved by the agent' });
    google.change(google.event('work', 'Other'), { title: 'Changed by somebody else' });
    // The usual look is due now, and waits for the agent.
    await home.wait(15);
    return { state: 'done', result: { ok: true } };
  });
  await events.settled();
  expect(acts.map(({ by }) => by.who)).toEqual([agent.who, { kind: 'outside', service: 'Google' }]);
});

// Risk: our days of a series are wrong, and nobody sees it.
test('each night the days of the service win, and the log says where they differ', async () => {
  const warned = quiet('warn');
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, events, account_id } = home;
  const series = invented_event('work', 'Run', '2027-01-12T09:00:00Z', {
    rule: ['RRULE:FREQ=WEEKLY;COUNT=3'],
  });
  google.put(series);
  await home.open();
  const { when } = series.event;
  const at = (day: string) =>
    when.is === 'times'
      ? {
          ...when,
          start: { ...when.start, at: `${day}T09:00:00Z` },
          end: { ...when.end, at: `${day}T10:00:00Z` },
        }
      : when;
  const days = (...names: string[]) => new Map(names.map((day) => [`${day}T09:00:00Z`, at(day)]));
  google.days.set('Run', days('2027-01-12', '2027-01-19', '2027-01-27'));
  const shown = () => titles('2027-01-11', '2027-03-01').map((one) => one.slice(5, 10));
  await home.wait(3600);
  expect(shown()).toEqual(['01-12', '01-19', '01-26']);
  await home.wait(17 * 3600);
  expect(shown()).toEqual(['01-12', '01-19', '01-27']);
  expect(warned.mock.calls.filter(([text]) => String(text).includes('series'))).toHaveLength(1);
  expect(JSON.stringify(warned.mock.calls)).not.toContain('"Run"');
  // A new rule takes the place of that answer at once.
  google.change(google.event('work', 'Run'), { rule: ['RRULE:FREQ=WEEKLY;COUNT=2'] });
  await events.look_now(account_id, { by: null });
  expect(shown()).toEqual(['01-12', '01-19']);
});

// Risk: an account whose service follows only some dates shows nothing for the others, as if there
// were no events. Gap: the sample and the other tests read a service that follows all dates.
test('dates that the service does not follow are read when somebody looks there', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, events } = home;
  google.follows = { from: '2026-01-01', until: '2028-02-01' };
  google.put(
    invented_event('work', 'Today', TUESDAY),
    invented_event('work', 'Wedding', '1995-06-10T11:00:00Z'),
    invented_event('work', 'Party', '1995-06-11T11:00:00Z'),
  );
  await home.open();
  const June_1995 = { from: '1995-06-01', until: '1995-07-01' };
  const ask = () =>
    events.days(PERSON, { dates: June_1995, time_zone: 'Europe/London', calendar_ids: null });
  expect(ask()).toMatchObject({ events: [], not_read: [June_1995] });
  await events.settled();
  const both = ['1995-06-10T12:00 Wedding', '1995-06-11T12:00 Party'];
  expect(titles('1995-06-01', '1995-07-01')).toEqual(both);
  expect(ask().not_read).toEqual([]);
  // A list of all events says what is still missing. A short list of the next ones does not.
  const list = (more: object) =>
    events.days(PERSON, { ...{ dates: null, time_zone: 'UTC', calendar_ids: null }, ...more });
  expect(list({}).not_read.map(({ from, until }) => `${from} ${until}`)).toEqual([
    '0001-01-01 1995-06-01',
    '1995-07-01 2026-01-01',
    '2028-02-01 9999-12-31',
  ]);
  expect(list({ not_over: true }).not_read).toMatchObject([{ from: '2028-02-01' }]);

  // The dates on the screen follow every 15 seconds. What is gone is asked for by itself.
  const party = { calendar_id: 'work', event_id: 'Party', day: null };
  google.put({ is: 'deleted', outside: party });
  google.asked.length = 0;
  await home.wait(14);
  expect(google.asked).toEqual([]);
  await home.wait(1);
  expect(titles('1995-06-01', '1995-07-01')).toEqual(both.slice(0, 1));
  expect(google.asked.toSorted()).toEqual(['work dates', 'work find Party', 'work since']);
  // Closed, they follow every five minutes, and no news writes nothing.
  [google.asked.length, home.writes] = [0, 0];
  await home.wait(299);
  expect(google.asked).toEqual(['list']);
  await home.wait(1);
  expect(google.asked.toSorted()).toEqual(['list', 'work dates', 'work since']);
  expect(home.writes).toBe(0);
  // Each open window names its dates, so two of them both follow.
  const June_1996 = { from: '1996-06-01', until: '1996-07-01' };
  events.opened(BY_PERSON, June_1996);
  events.opened(BY_PERSON, June_1995);
  await events.settled();
  google.asked.length = 0;
  await home.wait(15);
  expect(google.asked.filter((one) => one === 'work dates')).toHaveLength(2);
  // Dates that no window names any more are not asked for.
  for (let time = 0; time < 7; time++) {
    events.opened(BY_PERSON, { from: '2027-01-11', until: '2027-01-18' });
    google.asked.length = 0;
    await home.wait(15);
  }
  expect(google.asked).toEqual(['work since']);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T15:00 Today']);
});

// Risk: a question over many years leaves out a part of them, and says "not read" for ever.
test('a question over 100 years is read as a whole, in parts', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, events } = home;
  google.follows = { from: '2026-01-01', until: '2028-01-01' };
  google.put(
    invented_event('work', 'Birth', '1931-03-01T11:00:00Z'),
    invented_event('work', 'Far plan', '2030-12-30T11:00:00Z'),
  );
  await home.open();
  const ask = () =>
    events.days(PERSON, {
      ...{ dates: { from: '1930-01-01', until: '2031-01-01' }, time_zone: 'Europe/London' },
      calendar_ids: null,
    });
  expect(ask().not_read.map(({ from, until }) => [from, until])).toEqual([
    ['1930-01-01', '2026-01-01'],
    ['2028-01-01', '2031-01-01'],
  ]);
  await events.settled();
  const answer = ask();
  expect(answer.events.map(({ title }) => title)).toEqual(['Birth', 'Far plan']);
  expect(answer.not_read).toEqual([]);
  // The same question again asks the service for nothing new.
  google.asked.length = 0;
  ask();
  await events.settled();
  expect(google.asked).toEqual([]);
});

// Risk: a second calendar of Outlook, which has no lasting mark, shows an old time on the screen,
// or each of its whole readings wakes all screens.
test('a calendar without a lasting mark follows as fast, and no news writes nothing', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { google, titles, database } = home;
  google.put(invented_event('work', 'Review', TUESDAY), {
    is: 'unreadable',
    outside: { calendar_id: 'work', event_id: 'x', day: null },
    why: 'No time.',
  });
  google.forgets_marks = true;
  await home.open();
  const revision = () => database.read((sql) => sql.get('SELECT number FROM calendar_revision'));
  const whole = () => google.asked.filter((one) => one === 'work everything').length;
  google.change(google.event('work', 'Review'), { title: 'Later' });
  google.asked.length = 0;
  await home.wait(14);
  expect(whole()).toBe(0);
  await home.wait(1);
  expect(whole()).toBe(1);
  expect(titles('2027-01-12', '2027-01-13')).toEqual(['2027-01-12T15:00 Later']);

  const before = revision();
  [google.asked.length, home.writes] = [0, 0];
  for (let time = 0; time < 4; time++) await home.wait(15);
  expect(whole()).toBe(4);
  await home.wait(30);
  // Closed: every five minutes.
  google.asked.length = 0;
  await home.wait(269);
  expect(whole()).toBe(0);
  await home.wait(31);
  expect(whole()).toBe(1);
  expect([home.writes, revision()]).toEqual([0, before]);
});
