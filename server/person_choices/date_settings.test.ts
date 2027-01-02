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
import { date_settings_routes, TIME_ZONE } from './date_settings.ts';
import { person_choices } from './index.ts';

const SCREEN = {
  'x-regular-staff-client': JSON.stringify({
    kind: 'browser',
    device_id: 'birch-tab',
    version: 'development',
  }),
};

test('a listener hears each new time zone in the same write, and no other change', async () => {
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
  const choices = person_choices([
    {
      name: TIME_ZONE,
      changed(_tx, person, value) {
        heard.push([person.id, value]);
        if (value === 'Asia/Tokyo') throw new Error('the part refuses');
      },
    },
  ]);
  installCompatibility(app);
  installMiddleware(app, config);
  registerArea(
    app,
    { prefix: '/api', routes: date_settings_routes(choices) },
    { database, config, clock: buildClock(config) },
  );
  const read = async () =>
    (await app.inject({ url: '/api/date-settings', headers: SCREEN })).json();
  const save = async (payload: object, headers: Record<string, string> = SCREEN) =>
    (await app.inject({ method: 'PATCH', url: '/api/date-settings', headers, payload })).statusCode;

  expect(await read()).toEqual({ first_day: 'monday', hours: 24, time_zone: null });
  expect(await save({ first_day: 'sunday', hours: 12 })).toBe(200);
  expect(heard).toEqual([]);
  expect(await save({ time_zone: 'Europe/Berlin' })).toBe(200);
  expect(await save({ time_zone: 'Europe/Berlin' })).toBe(200);
  expect(heard).toEqual([['owner', 'Europe/Berlin']]);
  expect(await save({ hours: 24, time_zone: 'Asia/Tokyo' })).toBe(500);
  expect(await save({ time_zone: 'Europe/Nowhere' })).toBe(400);
  expect(await save({ hours: 24 }, {})).toBe(400);
  expect(await read()).toEqual({ first_day: 'sunday', hours: 12, time_zone: 'Europe/Berlin' });
});
