import { FIRST_PERSON } from '../core/authority/person.ts';
import { registerArea } from '../core/authority/register.ts';
import { IN_PROCESS_REQUEST_CONTEXT } from '../core/authority/identity.ts';
/** New boundary: Settings must not issue credentials before owner/config admission.
 * Reuse the synthetic Ticket database and Fastify injection, with no listener or provider.
 */
import { seed_machine_lease } from './fixture.ts';
import Fastify, { type FastifyInstance } from 'fastify';
import { expect, test, vi } from 'vitest';
import { advance, create, fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { loadConfig, type Config } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { OWNER, CHIEF, PlannerError, type Principal } from '../core/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { install_home_name } from './home_name.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { routes } from './routes.ts';
import { authenticate_machine_request } from '../executor/app_transport.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LINUX_EXECUTOR_SERVICE_NAME } from '../environments/linux_executor/configuration.ts';
import { render_service } from '../environments/linux_executor/units.ts';
import { mac_installation_paths } from '../executor/machine/platform.ts';
import { server_address_command } from './address_command.ts';
import { request_control } from '../lifecycle/control.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';

vi.mock('../lifecycle/control.ts', () => ({ request_control: vi.fn(async () => ({})) }));

/* A wrong write here stops the home from starting again under its supervisor, or trusts the
   wrong login. The config file and the supervisor's socket are fictional; nothing restarts. */
async function check_home_address_write(app: FastifyInstance, config: Config): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'home-address-'));
  const config_path = join(folder, 'config.yaml');
  writeFileSync(config_path, JSON.stringify({ port: 8790, update_repository: 'example/home' }));
  vi.stubEnv('REGULAR_STAFF_CONFIG_PATH', config_path);
  vi.stubEnv('REGULAR_STAFF_SERVER_CONTROL_SOCKET', join(folder, 'control.sock'));
  const restart = vi.mocked(request_control);
  restart.mockClear();
  const send = (payload: Record<string, unknown>, headers = {}) =>
    app.inject({ method: 'POST', url: '/machines/home-address', payload, headers });
  const settings = { login: 'mira@example.com', origin: 'https://mira-air.tail3f9c2.ts.net' };
  for (const payload of [
    {},
    { ...settings, extra: 1 },
    { ...settings, login: 'mira @example.com' },
    { ...settings, origin: 'http://mira-air.tail3f9c2.ts.net' },
    { ...settings, origin: 'https://mira-air.tail3f9c2.ts.net/path' },
    { ...settings, origin: 'https://panels.example.com' },
  ])
    expect((await send(payload)).statusCode, JSON.stringify(payload)).toBe(400);
  // An artifact is a page too, at this home's own origin, in the app or in a browser.
  for (const headers of [
    { origin: 'http://127.0.0.1:8790' },
    { origin: 'panels://app' },
    { origin: 'null' },
    { 'sec-fetch-site': 'same-origin' },
  ])
    expect((await send(settings, headers)).json().error.code, JSON.stringify(headers)).toBe(
      'agent_forbidden',
    );
  expect(JSON.parse(readFileSync(config_path, 'utf8'))).toEqual({
    port: 8790,
    update_repository: 'example/home',
  });
  expect(restart).not.toHaveBeenCalled();

  const reply = await send(settings, { 'sec-fetch-site': 'none' });
  expect(reply.statusCode).toBe(200);
  expect(reply.json()).toEqual({ restarting: true });
  expect(JSON.parse(readFileSync(config_path, 'utf8'))).toEqual({
    port: 8790,
    update_repository: 'example/home',
    trusted_ingress_provider: 'tailscale',
    trusted_ingress_allowed_login: settings.login,
    trusted_ingress_canonical_origin: settings.origin,
  });
  // The new file loads, so the home starts again with it.
  expect(loadConfig(config_path, {}).trusted_ingress_allowed_login).toBe(settings.login);
  expect(restart).toHaveBeenCalledExactlyOnceWith(join(folder, 'control.sock'), {
    version: 1,
    operation: 'restart',
  });

  // After a rename the home knows no owner on this Mac, so it checks the new name itself.
  const tool = join(folder, 'tailscale');
  const mac_is = (name: string, login = settings.login, more = {}) =>
    writeFileSync(
      tool,
      `#!${process.execPath}\nconsole.log(${JSON.stringify(
        JSON.stringify({
          BackendState: 'Running',
          Self: { DNSName: `${name}.tail3f9c2.ts.net.`, UserID: 7 },
          User: { 7: { LoginName: login } },
          ...more,
        }),
      )});`,
      { mode: 0o700 },
    );
  vi.stubEnv('REGULAR_STAFF_TAILSCALE_CLI', tool);
  config.trusted_ingress_provider = 'tailscale';
  config.trusted_ingress_allowed_login = settings.login;
  config.trusted_ingress_canonical_origin = settings.origin;
  const origin = 'https://mira-studio.tail3f9c2.ts.net';
  const rename = (headers = {}, remoteAddress = '127.0.0.1', payload = { origin }) =>
    app.inject({
      method: 'POST',
      url: '/api/machines/home-address/renamed',
      payload,
      headers,
      remoteAddress,
    });
  mac_is('mira-studio');
  for (const refused of [
    { origin: 'panels://app' },
    { 'sec-fetch-site': 'same-origin' },
    // Tailscale Serve writes these on a request from another device.
    { 'x-forwarded-for': '100.64.0.9' },
    { 'tailscale-user-login': settings.login },
  ])
    expect((await rename(refused)).json().error.code, JSON.stringify(refused)).toBe(
      'agent_forbidden',
    );
  expect((await rename({}, '100.64.0.9')).json().error.code).toBe('agent_forbidden');
  const false_name = { origin: 'https://mira-other.tail3f9c2.ts.net' };
  expect((await rename({}, '127.0.0.1', false_name)).statusCode).toBe(400);
  mac_is('mira-studio', 'other@example.com');
  expect((await rename()).json().error.detail).toEqual({ trusted_login: settings.login });
  mac_is('mira-studio', settings.login, { BackendState: 'Stopped' });
  expect((await rename()).statusCode).toBe(400);
  mac_is('mira-air');
  expect((await rename({}, '127.0.0.1', { origin: settings.origin })).json()).toEqual({
    restarting: false,
  });
  expect(restart).toHaveBeenCalledOnce();
  expect(JSON.parse(readFileSync(config_path, 'utf8')).trusted_ingress_canonical_origin).toBe(
    settings.origin,
  );
  mac_is('mira-studio');
  config.trusted_ingress_canonical_origin = `${settings.origin}:8443`;
  expect((await rename()).json().error.message).toContain('has a port');
  config.trusted_ingress_canonical_origin = settings.origin;
  // The home's own checks of each request run before the route.
  const guarded = Fastify();
  guarded.setErrorHandler((error, _request, reply) =>
    reply.code(400).send((error as PlannerError).toPayload()),
  );
  installMiddleware(guarded, config);
  install_home_name(guarded, config);
  const guarded_code = async (headers: Record<string, string>) =>
    (
      await guarded.inject({
        method: 'POST',
        url: '/api/machines/home-address/renamed',
        payload: false_name,
        headers,
      })
    ).statusCode;
  expect(await guarded_code({ host: 'mira-studio.tail3f9c2.ts.net' })).toBe(403);
  expect(await guarded_code({ host: '127.0.0.1:8790', origin: 'http://127.0.0.1:8790' })).toBe(403);
  // It reaches the route, which refuses the false name.
  expect(await guarded_code({ host: '127.0.0.1:8790' })).toBe(400);
  await guarded.close();
  expect(restart).toHaveBeenCalledOnce();
  // Many calls give one restart.
  for (const answer of await Promise.all(Array.from({ length: 12 }, () => rename())))
    expect(answer.json()).toEqual({ restarting: true });
  expect(JSON.parse(readFileSync(config_path, 'utf8'))).toEqual({
    port: 8790,
    update_repository: 'example/home',
    trusted_ingress_provider: 'tailscale',
    trusted_ingress_allowed_login: settings.login,
    trusted_ingress_canonical_origin: origin,
  });
  expect(restart).toHaveBeenCalledTimes(2);

  // A home that already trusts a login keeps it.
  config.trusted_ingress_provider = 'tailscale';
  expect((await send({ ...settings, login: 'other@example.com' })).statusCode).toBe(400);
  expect(JSON.parse(readFileSync(config_path, 'utf8')).trusted_ingress_allowed_login).toBe(
    settings.login,
  );
  expect(restart).toHaveBeenCalledTimes(2);
}

test('a home takes its address from the Mac app, and gives a join command only after valid admission', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  const home = 'https://panels.example';
  const revision = 'a'.repeat(40);
  config.app_sha = revision;
  let principal: Principal = OWNER;
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  const ensure = vi.fn(async (machine_id: string) => {
    expect(
      database.read((sql) =>
        sql.get<{ platform: string }>(
          'SELECT platform FROM machine_executor_credentials WHERE machine_id=?',
          [machine_id],
        ),
      )?.platform,
    ).toBe('darwin');
  });
  // This route awaits admission but does not consume the executor it returns.
  app.decorate('executor_registry', { ensure } as unknown as HomeExecutorRegistry);
  app.addHook('onRequest', async (request) => {
    Object.assign(request.raw, {
      [IN_PROCESS_REQUEST_CONTEXT]: { principal, conversationId: null },
    });
  });
  registerArea(
    app,
    { prefix: '', routes },
    {
      database,
      config,
      clock: buildClock(config),
    },
  );
  install_home_name(app, config);
  const count = () =>
    database.read(
      (sql) => sql.get<{ count: number }>('SELECT count(*) AS count FROM machines')!.count,
    );
  const before = count();
  const request = (payload: Record<string, unknown> = { name: 'Build Mac' }) =>
    app.inject({ method: 'POST', url: '/machines/join-command', payload });
  try {
    // Without an address, the home gives no join command. The Mac app sets one.
    expect((await request()).statusCode).toBe(400);
    await check_home_address_write(app, config);
    config.trusted_ingress_provider = null;
    config.trusted_ingress_canonical_origin = home;
    principal = { kind: 'manager', id: 'm' };
    const forbidden = await request();
    expect(forbidden.statusCode).toBe(400);
    expect(forbidden.json().error.code).toBe('agent_forbidden');
    principal = OWNER;
    for (const payload of [{}, { name: 1 }, { name: 'Mac', platform: 'linux' }, { name: '' }])
      expect((await request(payload)).statusCode).toBe(400);
    for (const origin of [null, 'http://panels.example']) {
      config.trusted_ingress_canonical_origin = origin;
      expect((await request()).statusCode).toBe(400);
    }
    config.trusted_ingress_canonical_origin = home;
    for (const sha of [null, 'short']) {
      config.app_sha = sha;
      expect((await request()).statusCode).toBe(400);
    }
    expect(count()).toBe(before);
    expect(ensure).not.toHaveBeenCalled();
    config.app_sha = revision;
    // This home has no executor for removals, so The Boss passes the right and stops there.
    for (const [who, code] of [
      [{ kind: 'manager', id: 'm' }, 'agent_forbidden'],
      [CHIEF, 'validation'],
    ] as const)
      for (const way of ['remove', 'gone']) {
        principal = who;
        const url = `/machines/${ORIGINAL_MAC_MACHINE_ID}/${way}`;
        const refusal = await app.inject({ method: 'POST', url, payload: {} });
        expect(refusal.json().error.code).toBe(code);
      }
    const response = await request();
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(Object.keys(result).sort()).toEqual(['command', 'credential', 'home_url', 'machine_id']);
    expect(result.home_url).toBe(home);
    expect(result.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.command).toContain(`--machine-id ${result.machine_id}`);
    expect(result.command).toContain(`--revision ${revision}`);
    expect(result.command).toContain(`--home ${home}`);
    expect(result.command).not.toContain(result.credential);
    expect(ensure).toHaveBeenCalledExactlyOnceWith(result.machine_id);
    expect(count()).toBe(before + 1);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});

// The switch hinges on this: machine code on the server's machine takes the home identity.
test('the home identity gets a credential that the server accepts, and a new one replaces it', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  const ensure = vi.fn(async () => {});
  app.decorate('executor_registry', { ensure } as unknown as HomeExecutorRegistry);
  await app.register(routes, {
    database,
    saved_keys: saved_keys_at(database, config.db_path),
    config,
    clock: buildClock(config),
    identity: () => ({
      principal: OWNER,
      conversationId: null,
      who: FIRST_PERSON,
      for_whom: null,
    }),
  });
  const issue = async () => {
    const reply = await app.inject({
      method: 'POST',
      url: `/machines/${HOME_MACHINE_ID}/credential`,
    });
    expect(reply.statusCode).toBe(200);
    return reply.json() as { machine_id: string; credential: string };
  };
  let writes = 0;
  app.get('/sign-in', (request) => {
    Object.assign(request, { trustedLogin: 'fixture@example.com' });
    return authenticate_machine_request(request, {
      database: {
        read: database.read,
        close: database.close,
        write: (work, options) => {
          writes++;
          return database.write(work, options);
        },
      },
      config,
    });
  });
  const authenticate = (credential: string, platform = process.platform) =>
    app.inject({
      method: 'GET',
      url: '/sign-in',
      headers: {
        'x-regular-staff-executor-id': HOME_MACHINE_ID,
        'x-regular-staff-executor-credential': credential,
        'x-regular-staff-executor-platform': platform,
      },
    });
  try {
    const first = await issue();
    expect(first.machine_id).toBe(HOME_MACHINE_ID);
    expect(ensure).toHaveBeenCalledWith(HOME_MACHINE_ID);
    const changed = process.platform === 'linux' ? 'darwin' : 'linux';
    for (const [platform, expected] of [
      [process.platform, 0],
      [process.platform, 0],
      [changed, 1],
      [changed, 0],
    ] as const) {
      writes = 0;
      expect((await authenticate(first.credential, platform)).body).toBe(HOME_MACHINE_ID);
      expect(writes).toBe(expected);
    }
    const second = await issue();
    expect((await authenticate(second.credential)).body).toBe(HOME_MACHINE_ID);
    expect((await authenticate(first.credential)).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test('machine list counts only live Tickets: a done or backlogged Ticket adds to neither count', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  database.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID, 0));
  const live = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const done = advance(database, create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID }));
  const backlogged = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  database.write((tx) => {
    tx.run('UPDATE tickets SET is_backlogged=1 WHERE id=?', [backlogged.id]);
    // The machine list reads these records, which the fixture does not project.
    for (const ticket of [live, done, backlogged])
      tx.run("INSERT OR REPLACE INTO navigation_records VALUES ('ticket',?,?)", [
        ticket.id,
        JSON.stringify({ ticket_status: 'agent_owned' }),
      ]);
  });
  const app = Fastify();
  await app.register(routes, {
    database,
    saved_keys: saved_keys_at(database, config.db_path),
    config,
    clock: buildClock(config),
    identity: () => ({
      principal: OWNER,
      conversationId: null,
      who: FIRST_PERSON,
      for_whom: null,
    }),
  });
  try {
    const reply = await app.inject({ method: 'GET', url: '/machines' });
    const mac = (reply.json() as { machines: Record<string, unknown>[] }).machines.find(
      (machine) => machine.machine_id === live.machine_id,
    )!;
    expect(mac.available).toBe(false);
    expect(mac.waiting_tickets).toBe(1);
    // This home has no address for other machines.
    expect(mac.server_address_command).toBeNull();
  } finally {
    await app.close();
  }
});

// Risk: the start file of the machine code changes its form, and the copied line then names no
// program. So a shell runs the line against the file that the installer writes.
test('the line for a new home address finds the machine code from its start file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'address command '));
  try {
    const run = (platform: string) =>
      execFileSync('/bin/sh', ['-c', server_address_command(platform, 'https://new.example')], {
        env: { HOME: home, PATH: process.env.PATH },
        encoding: 'utf8',
      });
    const program = (path: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    };
    const runtime = join(home, 'releases/one');
    program(join(runtime, 'bin/panels'));
    const units = join(home, '.config/systemd/user');
    mkdirSync(units, { recursive: true });
    writeFileSync(
      join(units, LINUX_EXECUTOR_SERVICE_NAME),
      render_service(
        {
          installation: join(home, 'installation'),
          data: join(home, 'data'),
          executor_id: ORIGINAL_MAC_MACHINE_ID,
          server_url: 'https://old.example',
          revision: 'a'.repeat(40),
          home,
        },
        runtime,
      ),
    );
    expect(run('linux')).toBe('executor server-address --url https://new.example\n');
    renameSync(
      join(units, LINUX_EXECUTOR_SERVICE_NAME),
      join(units, 'panels-executor-typescript.service'),
    );
    program(mac_installation_paths(home).console);
    for (const platform of ['linux', 'darwin'])
      expect(run(platform)).toBe('executor server-address --url https://new.example\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
