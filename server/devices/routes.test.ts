/** Distinct risk: a removed app keeps working, is recorded again, or another kind of client can be
 * removed, or an app that was not removed is refused. No test covers the Devices routes or the refusal. Reuse the schema seed, the real
 * middleware and Fastify injection, with no listener. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import { application_schema_seed } from '../core/database/admission.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { PlannerError } from '../core/contracts.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { registerArea } from '../core/authority/register.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { seed_home_machine_row } from '../environments/bootstrap.ts';
import { register_device } from '../notifications/apns_data.ts';
import { register_subscription } from '../notifications/data.ts';
import { desktop_notification_streams } from '../notifications/desktop_streams.ts';
import type { NotificationIntent } from '../notifications/contracts.ts';
import { routes as notification_routes } from '../notifications/routes.ts';
import { initialize_server_location } from '../server_link/data.ts';
import { remember_client_version } from '../client_versions/data.ts';
import { routes } from './routes.ts';

test('the list shows apps only, and a removed app is refused and not recorded again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-devices-'));
  const path = join(root, 'test.sqlite');
  const database = createDatabaseFromSeed(path, application_schema_seed, () => {});
  database.write(seed_home_machine_row);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const clock = buildClock(config);
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  installMiddleware(app, config, new WriteAdmission(join(root, 'barrier')), undefined, {
    database,
    clock,
  });
  registerArea(app, { prefix: '/api', routes }, { database, config, clock });
  registerArea(app, { prefix: '/api', routes: notification_routes }, { database, config, clock });
  const identity = (kind: string, device_id: string, name?: string) =>
    // New enough to pass the version gate, which is not under test here.
    JSON.stringify({
      kind,
      device_id,
      version: '1',
      build: 1e6,
      bridge_version: 1e3,
      ...(name ? { name } : {}),
    });
  const phone = identity('ios', 'fern-phone', 'iPhone 15');
  const mac = identity('desktop', 'oak-mac', 'Oak');
  const call = (client: string, method: 'GET' | 'DELETE' = 'GET', url = '/api/devices') =>
    app.inject({ method, url, headers: { 'x-regular-staff-client': client } });
  for (const client of [
    phone,
    mac,
    identity('browser', 'birch-tab'),
    identity('machine', 'agents-box'),
    identity('cli', 'terminal'),
  ])
    expect((await call(client)).statusCode).toBe(200);

  const list = (await call(mac)).json();
  expect(list.home).toEqual({ name: 'Home', icon: 'server' });
  expect(list.devices[0]).toMatchObject({ device_id: 'oak-mac', name: 'Oak', this_device: true });
  expect(new Set(list.devices.map((d: { device_id: string }) => d.device_id))).toEqual(
    new Set(['oak-mac', 'birch-tab', 'fern-phone']),
  );
  expect(list.devices.find((d: { kind: string }) => d.kind === 'ios')).toMatchObject({
    name: 'iPhone 15',
    this_device: false,
    added_at: expect.any(Number),
    last_used_at: expect.any(Number),
  });

  // Not this device, and not an agent machine.
  expect((await call(mac, 'DELETE', '/api/devices/desktop/oak-mac')).statusCode).toBe(400);
  expect((await call(mac, 'DELETE', '/api/devices/machine/agents-box')).statusCode).toBe(404);

  // Each token names the app that registered it. Remove deletes only that app's tokens.
  database.write((tx) => {
    const token = (device_token: string, client_device_id: string | null) =>
      register_device(tx, {
        device_token,
        bundle_id: 'app.example',
        environment: 'production',
        client_device_id,
        now: 1,
      });
    token('fern-token', 'fern-phone');
    token('willow-token', 'willow-phone');
    token('fern-token', null); // A registration without the header keeps the link.
    token('early-token', null); // From before the ids. It can be the removed iPhone's.
    for (const [name, client_device_id] of [
      ['birch', 'birch-tab'],
      ['ash', 'ash-tab'],
      ['early', null], // From before the ids. It can be the removed browser's.
    ] as const)
      register_subscription(tx, {
        endpoint: `https://push.example/${name}`,
        p256dh: 'p256dh-key',
        auth: 'auth-key',
        client_device_id,
        now: 1,
      });
  });
  const tokens = () =>
    database.read((sql) => ({
      apns: sql.all('SELECT device_token FROM notification_apns_devices ORDER BY 1'),
      web: sql.all('SELECT endpoint FROM notification_push_subscriptions ORDER BY 1'),
    }));
  expect((await call(mac, 'DELETE', '/api/devices/browser/birch-tab')).statusCode).toBe(200);
  expect((await call(mac, 'DELETE', '/api/devices/ios/fern-phone')).json()).toEqual({
    removed: true,
  });
  expect(tokens()).toEqual({
    apns: [{ device_token: 'willow-token' }],
    web: [{ endpoint: 'https://push.example/ash' }],
  });
  // Only a browser keeps copies of files that its page cannot clear.
  expect((await call(identity('browser', 'birch-tab'))).headers['clear-site-data']).toBe('"cache"');
  const refused = await call(phone);
  expect(refused.statusCode).toBe(410);
  expect(refused.json().error.code).toBe('device_removed');
  // Only that exact row is refused: the same id in another kind still works, and a header
  // whose id cannot be read is a plain validation error, never a removal.
  expect((await call(identity('browser', 'fern-phone'))).statusCode).toBe(200);
  for (const unreadable of ['{', JSON.stringify({ kind: 'ios', version: '1' })]) {
    const answer = await call(unreadable);
    expect(answer.statusCode).toBe(400);
    expect(answer.json().error.code).toBe('validation');
  }
  expect(
    (await call(mac))
      .json()
      .devices.map((d: { device_id: string }) => d.device_id)
      .sort(),
  ).toEqual(['fern-phone', 'oak-mac']);
  // An answer that was on its way when the owner removed the phone.
  remember_client_version(database, JSON.parse(phone), clock.nowUnix() + 61);
  // The refusal did not record the phone again, and a second Remove finds nothing.
  expect(
    database.read((sql) =>
      sql.get('SELECT removed_at IS NOT NULL AS removed FROM client_versions WHERE device_id=?', [
        'fern-phone',
      ]),
    ),
  ).toEqual({ removed: 1 });
  expect((await call(mac, 'DELETE', '/api/devices/ios/fern-phone')).statusCode).toBe(404);
  // The phone erases itself and comes back as a new installation.
  expect((await call(identity('ios', 'fern-phone-2'))).statusCode).toBe(200);

  // A Mac app's open notification stream ends before its next notification once it is removed.
  const elm = identity('desktop', 'elm-mac');
  const streams = desktop_notification_streams(database);
  const stream = call(elm, 'GET', '/api/notifications/desktop');
  await vi.waitFor(() => expect(streams.listening).toBe(true));
  expect((await call(mac, 'DELETE', '/api/devices/desktop/elm-mac')).statusCode).toBe(200);
  streams.send({ title: 'Fictional', body: 'b', route: '/', tag: 't' } as NotificationIntent);
  expect((await stream).body).not.toContain('Fictional');
  expect(streams.listening).toBe(false);

  // The same stream ends on a server that moved. Its app would else wait there for nothing.
  initialize_server_location(database);
  const last = call(mac, 'GET', '/api/notifications/desktop');
  await vi.waitFor(() => expect(streams.listening).toBe(true));
  database.write((tx) =>
    tx.run("UPDATE server_link SET state='moved', server_url='https://new.example'"),
  );
  streams.send({ title: 'Fictional', body: 'b', route: '/', tag: 't' } as NotificationIntent);
  expect((await last).body).not.toContain('Fictional');
  expect(streams.listening).toBe(false);
});
