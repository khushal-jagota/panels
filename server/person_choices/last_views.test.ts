/** Distinct risk: a list opens in the view that somebody used in another place. */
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
import { last_view_routes } from './last_views.ts';

const SCREEN = {
  'x-regular-staff-client': JSON.stringify({
    kind: 'browser',
    device_id: 'birch-tab',
    version: 'development',
  }),
};

test('each place remembers its own last view', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-last-views-'));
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
  installCompatibility(app);
  installMiddleware(app, config);
  registerArea(
    app,
    { prefix: '/api', routes: last_view_routes },
    { database, config, clock: buildClock(config) },
  );
  const at = (place: string) => ({
    url: `/api/last-views?place=${encodeURIComponent(place)}`,
    headers: SCREEN,
  });
  const last = async (place: string) => (await app.inject(at(place))).json();

  expect(await last('creators@list')).toEqual({ view_id: null });
  const saved = await app.inject({
    ...at('creators@list'),
    method: 'PUT',
    payload: { view_id: 'by-fee' },
  });
  expect(saved.statusCode).toBe(200);
  expect(await last('creators@list')).toEqual({ view_id: 'by-fee' });
  expect(await last('creators@january')).toEqual({ view_id: null });
});
