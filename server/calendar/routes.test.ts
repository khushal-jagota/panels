/** What goes over HTTP: the question, who asks, and the file. The answers have their own tests. */
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { registerArea } from '../core/authority/register.ts';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { create_calendar_routes } from './routes.ts';
import { CalendarResources } from './resource_versions.ts';
import { small_home } from './testing/home.ts';
import { invented_calendar, invented_event } from './testing/invented_service.ts';

afterEach(() => void vi.useRealTimers());

// Risk: a screen cannot ask what the calendar can answer, a wrong question breaks the server, or an
// open screen keeps an old answer after a change.
test('a screen turns the calendar on, asks for days and hears of a change', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { database, events, google } = home;
  google.put(invented_event('work', 'Café / plan', '2027-01-12T15:00:00Z'));
  const config = loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' });
  const app = Fastify();
  installCompatibility(app);
  const area = { prefix: '/api', routes: create_calendar_routes(events) };
  registerArea(app, area, { database, config, clock: buildClock(config) });
  const at = (path: string, question: object) =>
    `/api/calendar/${path}?question=${encodeURIComponent(JSON.stringify(question))}`;
  const days = at('days', {
    ...{ dates: { from: '2027-01-12', until: '2027-01-13' }, time_zone: 'Europe/London' },
  });
  // Only an app is a person. An agent or a program that opens the page turns no account on.
  const headers = {
    'x-regular-staff-client': JSON.stringify({ device_id: 'fern', version: '1', kind: 'browser' }),
  };
  const setup = async () => (await app.inject({ url: '/api/calendar/setup', headers })).json();
  const revision = () =>
    database.read(
      (sql) =>
        new CalendarResources(events).capture(
          sql,
          { raw: { rawHeaders: [] }, headers: {} } as unknown as FastifyRequest,
          days,
        )!.revision,
    );

  await app.inject({ method: 'POST', url: '/api/calendar/open' });
  expect((await setup()).accounts).toMatchObject([{ state: { is: 'off' } }]);
  const dates = { from: '2027-01-11', until: '2027-01-18' };
  const opening = { method: 'POST', url: '/api/calendar/open', headers } as const;
  expect((await app.inject({ ...opening, payload: { dates: 'January' } })).statusCode).toBe(400);
  expect((await setup()).accounts).toMatchObject([{ state: { is: 'off' } }]);
  await app.inject({ ...opening, payload: { dates } });
  await events.settled();
  expect((await setup()).accounts).toMatchObject([{ state: { is: 'ready' } }]);
  const [event] = (await app.inject(days)).json().events;
  expect(event).toMatchObject({ title: 'Café / plan', on_screen: { start: '2027-01-12T15:00' } });

  const before = revision();
  await home.wait(15);
  expect(revision()).toBe(before);
  google.change(google.event('work', 'Café / plan'), { title: 'Later' });
  await home.wait(15);
  expect(revision()).not.toBe(before);

  const file = await app.inject(
    at('event.ics', { event_id: event.event_id, day: null, time_zone: 'Europe/London' }),
  );
  expect(file.headers['content-type']).toBe('text/calendar; charset=utf-8');
  expect(file.headers['content-disposition']).toContain("filename*=UTF-8''Later.ics");
  expect(file.body).toContain('SUMMARY:Later');

  const change = { is: 'choices', choices: { shows_weekends: false } };
  const post = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/calendar/setup', headers, payload });
  expect((await post({ change })).statusCode).toBe(200);
  expect((await setup()).choices).toMatchObject({ shows_weekends: false });
  const { id: calendar_id } = (await setup()).calendars[0];
  const counts = { is: 'counts_as_my_time', calendar_id, counts: true };
  for (const colour of ['colour-3', null])
    await post({ change: { is: 'calendar_colour', calendar_id, colour } });
  await post({ change: counts });
  await post({ change: { is: 'calendar_colour', calendar_id, colour: 'colour-4' } });
  expect((await setup()).calendars).toMatchObject([
    { colour: 'colour-4', counts_as_my_time: true },
  ]);
  const wrong = [
    await app.inject('/api/calendar/days?question=x'),
    await app.inject(at('days', { time_zone: 'Mars/Base' })),
    await app.inject(at('event', { event_id: 'x', day: '2027-13-45', time_zone: 'UTC' })),
    await post({ change: { ...counts, counts: 'perhaps' } }),
  ];
  expect(wrong.map(({ statusCode }) => statusCode)).toEqual([400, 400, 400, 400]);
  await app.close();
});
