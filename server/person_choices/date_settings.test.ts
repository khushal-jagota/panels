/** Distinct risk: a part that moves reminders misses a new time zone, or keeps its own write when
 * the change is refused. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, onTestFinished, test } from 'vitest';
import { registerArea } from '../core/authority/register.ts';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { application_schema_seed } from '../core/database/admission.ts';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { date_settings_routes, time_zone_of } from './date_settings.ts';

const SCREEN = {
  'x-regular-staff-client': JSON.stringify({
    kind: 'browser',
    device_id: 'birch-tab',
    version: 'development',
  }),
};

test('a listener hears each new zone that counts in the same write, and no other change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-date-settings-'));
  const path = join(root, 'test.sqlite');
  const database = createDatabaseFromSeed(path, application_schema_seed, () => {});
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const app = Fastify();
  onTestFinished(async () => {
    await app.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  });
  const heard: unknown[] = [];
  installCompatibility(app);
  installMiddleware(app, config);
  registerArea(
    app,
    {
      prefix: '/api',
      routes: date_settings_routes([
        (_tx, person, zone) => {
          heard.push([person.id, zone]);
          if (zone === 'Asia/Tokyo') throw new Error('the part refuses');
        },
      ]),
    },
    { database, config, clock: buildClock(config) },
  );
  const read = async () =>
    (await app.inject({ url: '/api/date-settings', headers: SCREEN })).json();
  const send = async (
    method: 'PATCH' | 'PUT',
    path: string,
    payload: object,
    headers: Record<string, string> = SCREEN,
  ) =>
    (await app.inject({ method, url: `/api/date-settings${path}`, headers, payload })).statusCode;
  const save = (payload: object, headers?: Record<string, string>) =>
    send('PATCH', '', payload, headers);
  const device = (time_zone: string, headers?: Record<string, string>) =>
    send('PUT', '/device-time-zone', { time_zone }, headers);

  const first = { first_day: 'monday', hours: 24, time_zone: null, device_time_zone: null };
  expect(await read()).toEqual(first);
  expect(await save({ first_day: 'sunday', hours: 12 })).toBe(200);
  expect(heard).toEqual([]);

  expect(await device('Europe/Lisbon')).toBe(200);
  expect(await device('Europe/Lisbon')).toBe(200);
  expect(heard.splice(0)).toEqual([['owner', 'Europe/Lisbon']]);
  expect(await save({ time_zone: 'Europe/Berlin' })).toBe(200);
  expect(heard.splice(0)).toEqual([['owner', 'Europe/Berlin']]);
  // The chosen zone counts, so a device that moves changes nothing now.
  expect(await device('America/Lima')).toBe(200);
  expect(heard).toEqual([]);
  expect(await save({ time_zone: null })).toBe(200);
  expect(heard.splice(0)).toEqual([['owner', 'America/Lima']]);

  expect(await save({ hours: 24, time_zone: 'Asia/Tokyo' })).toBe(500);
  expect(await save({ time_zone: 'Europe/Nowhere' })).toBe(400);
  expect(await save({ hours: 24 }, {})).toBe(400);
  expect(await device('Europe/Oslo', {})).toBe(400);
  expect(await read()).toEqual({
    first_day: 'sunday',
    hours: 12,
    time_zone: null,
    device_time_zone: 'America/Lima',
  });
  expect(database.read((sql) => time_zone_of(sql, { kind: 'person', id: 'owner' }))).toBe(
    'America/Lima',
  );
});
