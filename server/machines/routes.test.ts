import { registerArea } from '../core/authority/register.ts';
import { IN_PROCESS_REQUEST_CONTEXT } from '../core/authority/identity.ts';
/** New boundary: Settings must not issue credentials before owner/config admission.
 * Reuse the synthetic Ticket database and Fastify injection, with no listener or provider.
 */
import { seed_machine_lease } from './fixture.ts';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { advance, create, fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { OWNER, CHIEF, PlannerError, type Principal } from '../core/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { routes } from './routes.ts';
import { authenticate_executor } from './executor_credentials.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request_control } from '../lifecycle/control.ts';

vi.mock('../lifecycle/control.ts', () => ({ request_control: vi.fn(async () => ({})) }));

test('join command refuses invalid admission before issuance and registers after the grant commits', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  const home = 'https://panels.example';
  const revision = 'a'.repeat(40);
  config.trusted_ingress_canonical_origin = home;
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
  const count = () =>
    database.read(
      (sql) => sql.get<{ count: number }>('SELECT count(*) AS count FROM machines')!.count,
    );
  const before = count();
  const request = (payload: Record<string, unknown> = { name: 'Build Mac' }) =>
    app.inject({ method: 'POST', url: '/machines/join-command', payload });
  try {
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
    principal = CHIEF;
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
    await app.close();
  }
});

// The switch hinges on this: machine code on the server's machine takes the home identity.
test('the home identity gets a credential that the server accepts, and a new one replaces it', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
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
    config,
    clock: buildClock(config),
    identity: () => ({ principal: OWNER, conversationId: null }),
  });
  const issue = async () => {
    const reply = await app.inject({
      method: 'POST',
      url: `/machines/${HOME_MACHINE_ID}/credential`,
    });
    expect(reply.statusCode).toBe(200);
    return reply.json() as { machine_id: string; credential: string };
  };
  const authenticate = (credential: string) =>
    database.write((tx) => authenticate_executor(tx, HOME_MACHINE_ID, credential, null));
  try {
    const first = await issue();
    expect(first.machine_id).toBe(HOME_MACHINE_ID);
    expect(ensure).toHaveBeenCalledWith(HOME_MACHINE_ID);
    expect(authenticate(first.credential)).toBe(HOME_MACHINE_ID);
    const second = await issue();
    expect(authenticate(second.credential)).toBe(HOME_MACHINE_ID);
    expect(() => authenticate(first.credential)).toThrow(
      'Executor credential is required or invalid',
    );
  } finally {
    await app.close();
  }
});

test('machine list counts only live Tickets: a done or backlogged Ticket adds to neither count', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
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
    config,
    clock: buildClock(config),
    identity: () => ({ principal: OWNER, conversationId: null }),
  });
  try {
    const reply = await app.inject({ method: 'GET', url: '/machines' });
    const mac = (reply.json() as { machines: Record<string, unknown>[] }).machines.find(
      (machine) => machine.machine_id === live.machine_id,
    )!;
    expect(mac.available).toBe(false);
    expect(mac.waiting_tickets).toBe(1);
  } finally {
    await app.close();
  }
});

/* A wrong write here stops the home from starting again under its supervisor, or trusts the
   wrong login. The config file and the supervisor's socket are fictional; nothing restarts. */
test('the home writes its Tailscale settings, keeps its other settings, and restarts after it answers', async () => {
  const database = fixture();
  const folder = mkdtempSync(join(tmpdir(), 'home-address-'));
  const config_path = join(folder, 'config.yaml');
  writeFileSync(config_path, JSON.stringify({ port: 8790, update_repository: 'example/home' }));
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  vi.stubEnv('PLAN_CONFIG_PATH', config_path);
  vi.stubEnv('PLAN_SERVER_CONTROL_SOCKET', join(folder, 'control.sock'));
  const restart = vi.mocked(request_control);
  restart.mockClear();
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  await app.register(routes, {
    database,
    config,
    clock: buildClock(config),
    identity: () => ({ principal: OWNER, conversationId: null }),
  });
  const send = (payload: Record<string, unknown>, headers = {}) =>
    app.inject({ method: 'POST', url: '/machines/home-address', payload, headers });
  const settings = { login: 'mira@example.com', origin: 'https://mira-air.tail3f9c2.ts.net' };
  try {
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

    // A home that already trusts a login keeps it.
    config.trusted_ingress_provider = 'tailscale';
    expect((await send({ ...settings, login: 'other@example.com' })).statusCode).toBe(400);
    expect(JSON.parse(readFileSync(config_path, 'utf8')).trusted_ingress_allowed_login).toBe(
      settings.login,
    );
    expect(restart).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});
