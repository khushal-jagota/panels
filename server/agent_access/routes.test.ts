import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { createDatabase } from '../core/database/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { keep_card } from '../conversation/account_readings/index.ts';
import { empty_machine_snapshot } from '../executor/backend_snapshot.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type { AgentAccessResponse } from './contracts.ts';
import { routes } from './routes.ts';

// Risk: only the User may change access, which is stricter than the Chief's rule for Panels itself.
const OWNER_LOGIN = { 'tailscale-user-login': 'owner@example.test' };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function host() {
  const dir = mkdtempSync(join(tmpdir(), 'panels-agent-access-')),
    path = join(dir, 'db.sqlite');
  const setup = new BetterSqlite3(path);
  setup.exec(
    `CREATE TABLE recipient_lifecycles(recipient_kind TEXT,recipient_id TEXT,generation INTEGER,retiring INTEGER); CREATE TABLE managers(id TEXT PRIMARY KEY); CREATE TABLE tickets(id TEXT PRIMARY KEY,manager_id TEXT,conversation_id TEXT); CREATE TABLE ticket_conversations(conversation_id TEXT PRIMARY KEY,ticket_id TEXT); CREATE TABLE agents(agent_key TEXT PRIMARY KEY,conversation_id TEXT); CREATE TABLE agent_launch_tokens(token_hash TEXT PRIMARY KEY,conversation_id TEXT UNIQUE); INSERT INTO managers VALUES ('m'),('chief'); INSERT INTO tickets VALUES ('t','m','c_worker'); INSERT INTO agents VALUES ('manager_chief','c_chief'),('manager_m','c_manager');
     CREATE TABLE agent_access (program TEXT PRIMARY KEY, access TEXT NOT NULL, changed_at INTEGER NOT NULL);
     CREATE TABLE machines(machine_id TEXT PRIMARY KEY,name TEXT,removed_at_ms INTEGER);
     CREATE TABLE machine_backend_snapshots(machine_id TEXT,backend_key TEXT,account_id TEXT,snapshot_json TEXT,read_at TEXT,refresh_failure_json TEXT,PRIMARY KEY(machine_id,backend_key,account_id));
     CREATE TABLE machine_backend_state(machine_id TEXT,backend_key TEXT,account_id TEXT,capabilities_json TEXT,usage_json TEXT);
     CREATE TABLE conversations(conversation_id TEXT PRIMARY KEY,backend_key TEXT);
     CREATE TABLE conversation_lifecycle_facts(conversation_id TEXT,kind TEXT,status TEXT);`,
  );
  setup.close();
  const database = createDatabase(path),
    app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: path,
    PLAN_TEST_MODE: '1',
    PLAN_FAKE_NOW: '2026-12-16T10:00:00+00:00',
  });
  config.trusted_ingress_provider = 'tailscale';
  config.trusted_ingress_allowed_login = 'owner@example.test';
  config.trusted_ingress_canonical_origin = 'https://panels.example';
  installMiddleware(app, config);
  const settle = vi.fn(async () => ({}));
  const conversationSystem = {
    apply_program_access: settle,
  } as unknown as ConversationSystem;
  registerArea(
    app,
    { prefix: '/api', routes },
    { database, config, clock: buildClock(config), conversationSystem },
  );
  cleanups.push(async () => {
    await app.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const choose = (headers: Record<string, string>, programs: Record<string, string>) =>
    app.inject({ method: 'PUT', url: '/api/agent-access', headers, payload: { programs } });
  const access = async (): Promise<Record<string, string>> => {
    const read = await app.inject({ url: '/api/agent-access', headers: OWNER_LOGIN });
    return Object.fromEntries(
      (read.json() as AgentAccessResponse).programs.map(({ program, access }) => [program, access]),
    );
  };
  return { app, database, choose, access, settle };
}

const callers: [
  string,
  (database: Parameters<typeof launch_headers>[0]) => Record<string, string>,
][] = [
  ['the Chief', (database) => launch_headers(database, 'c_chief')],
  ['a Manager', (database) => launch_headers(database, 'c_manager')],
  ['a Worker', (database) => launch_headers(database, 'c_worker')],
  [
    'the CLI',
    () => ({
      ...OWNER_LOGIN,
      'x-panels-client': JSON.stringify({ kind: 'cli', device_id: 'mac', version: 'development' }),
    }),
  ],
];
test('only the User changes the access of a program, and each change settles the waiting asks', async () => {
  const { database, choose, access, settle, app } = await host();
  // A home that never chose starts each program as before.
  expect(await access()).toMatchObject({
    claude: 'full',
    codex: 'full',
    antigravity: 'full',
    hermes_agent: 'ask_first',
    pi_coding_agent: 'full',
    muse_code: 'ask_first',
  });
  const before = await access();
  for (const [name, headers] of callers) {
    const refused = await choose(headers(database), { claude: 'ask_first' });
    expect(refused.statusCode, name).toBe(400);
    expect(refused.json().error.code, name).toBe('agent_forbidden');
  }
  // One program without a choice refuses the whole change.
  const fixed = await choose(OWNER_LOGIN, { codex: 'ask_first', pi_coding_agent: 'ask_first' });
  expect(fixed.json().error.code).toBe('validation');
  expect(await access()).toEqual(before);
  expect(settle).not.toHaveBeenCalled();

  settle.mockRejectedValueOnce(new Error('a release failed'));
  expect((await choose(OWNER_LOGIN, { claude: 'ask_first' })).statusCode).toBe(200);
  expect(await access()).toEqual({ ...before, claude: 'ask_first' });
  // A window reads its pages again after each change, also while the answer stays yes.
  database.write((tx) => tx.run("INSERT INTO conversations VALUES('a','claude'),('b','codex')"));
  const pages = async () =>
    (await app.inject({ url: '/api/agent-access/asks-first', headers: OWNER_LOGIN })).json();
  const one = await pages();
  await choose(OWNER_LOGIN, { codex: 'ask_first' });
  const both = await pages();
  expect([one.asks_first, both.asks_first]).toEqual([true, true]);
  expect(both.version).not.toBe(one.version);
  await choose(OWNER_LOGIN, { codex: 'full', claude: 'full' });
  const none = await pages();
  expect(none.version).not.toBe(both.version);
  // One more agent changes nothing while no program asks first.
  database.write((tx) => tx.run("INSERT INTO conversations VALUES('c','codex')"));
  expect(await pages()).toEqual(none);
  expect(settle).toHaveBeenCalledTimes(3);

  // An older iPhone app reads its one switch and cannot change it.
  const old = (enabled?: boolean) =>
    app.inject({
      method: enabled === undefined ? 'GET' : 'PUT',
      url: '/api/dangerous-mode',
      headers: OWNER_LOGIN,
      ...(enabled === undefined ? {} : { payload: { enabled } }),
    });
  expect((await old()).json().enabled).toBe(false);
  const chosen = await access();
  expect((await old(true)).json().error.message).toMatch(/^Update the app to change this/);
  expect(await access()).toEqual(chosen);
  const all = Object.fromEntries(
    Object.keys(chosen)
      .filter((program) => !['pi_coding_agent', 'muse_code'].includes(program))
      .map((program) => [program, 'full']),
  );
  await choose(OWNER_LOGIN, all);
  expect((await old()).json().enabled).toBe(true);
});

// Risk: Settings names a computer that a person removed, or counts agents that do not work.
test('the list says what is on the computers, who works now and when a change reaches them', async () => {
  const { app, database } = await host();
  database.write((tx) => {
    tx.run("INSERT INTO machines VALUES('build','Build host',NULL),('old','Old host',1)");
    for (const machine_id of ['build', 'old'])
      for (const [program, account_id] of [
        ['claude', 'claude'],
        ['claude', 'second'],
        ['codex', 'codex'],
      ] as const) {
        const backend_key = parse_backend_instance_id(program);
        const snapshot = {
          ...empty_machine_snapshot(backend_key, ''),
          installed: machine_id === 'build' || program === 'codex',
          ...(program === 'claude'
            ? { missing_sandbox_tools: { names: ['socat'], install_command: 'get socat' } }
            : {}),
        };
        keep_card(tx, { machine_id, backend_key, account_id }, { snapshot });
      }
    tx.run("INSERT INTO conversations VALUES('a','claude'),('b','claude'),('c','codex')");
    tx.run(
      "INSERT INTO conversation_lifecycle_facts VALUES('a','turn','running'),('b','turn','completed'),('c','turn','intent')",
    );
  });
  const { programs } = (
    await app.inject({ url: '/api/agent-access', headers: OWNER_LOGIN })
  ).json() as AgentAccessResponse;
  const of = (program: string) => programs.find((one) => one.program === program);
  expect(of('claude')).toMatchObject({
    label: 'Claude Code',
    installed: true,
    working: 1,
    takes_change: 'now',
    missing_sandbox: [{ computer: 'Build host', tools: ['socat'], install_command: 'get socat' }],
  });
  expect(of('codex')).toMatchObject({
    installed: true,
    working: 1,
    takes_change: 'next_message',
    missing_sandbox: [],
  });
  expect(of('hermes_agent')).toMatchObject({ installed: false, working: 0, takes_change: 'now' });
});
