import { SourceDispatcher } from '../measure_sources/dispatcher.ts';
import { create_source, submit_script } from '../measure_sources/actions.ts';
import { read_run_detail, read_source } from '../measure_sources/data.ts';
import { admit_scheduled_run, request_run } from '../measure_sources/run_actions.ts';
import { source_slot } from '../measure_sources/logic/local_time.ts';
import { Runtime } from '../measure_sources/runtime/supervisor.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { choose_program_modes } from '../agent_access/index.ts';
import { modes_of } from '../agent_access/modes.ts';
import { CommandApprovals } from '../command_approvals/index.ts';
import * as watches from '../watches/data.ts';
import { edit_ticket } from '../tickets/data/index.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { TestClock } from '../core/clock.ts';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { create_connections } from '../connections/compose.ts';
import { drop_draft, end_interrupted_drafts, read_draft } from '../connections/drafts/data.ts';
import { first_waiting } from '../connections/waiting.ts';
import { connection_paths } from '../connections/vault.ts';
import { ConnectorProcess } from '../connections/connector/process.ts';
import type { Connector, ConnectorSettings } from '../connections/connector/process.ts';
import { check_sign_in_faults } from '../connections/testing/sign_in_faults.ts';
import { check_early_renewal } from '../connections/testing/early_renewal.ts';
import { check_machine_without_home, check_what_travels } from '../connections/testing/replica.ts';
import { check_connector_borders } from '../connections/testing/connector_borders.ts';
import { is_listed_read, named_tools } from '../connections/permissions/logic/built_in_scripts.ts';
import { check_tool_addresses } from '../connections/testing/plain_addresses.ts';
import { check_request_words } from '../connections/testing/request_words.ts';
import { mark_restored, unsettled_restore } from '../connections/restored.ts';
import { reads_that_nobody_looked_at } from '../connections/tools/doubtful_reads.ts';
import { tool_effect } from '../connections/connector/tool_effect.ts';
import { GIT_TOOLS, MATCHED_TOOLS } from '../github/logic/tools.ts';
import { check_named_is_sent } from '../github/testing/plain_requests.ts';
import { createConnectionRoutes } from '../connections/routes.ts';
import { setup_steps } from '../connections/setup_steps.ts';
import type { Acted, Caller, ServiceProgram } from '../connections/contracts.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { insert_cloud_computer, tasks_on } from '../cloud/data.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { loadConfig } from '../core/config.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { InventedConnector } from '../connections/testing/invented_connector.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { setup } from './conversation_core_fixture.ts';
import { create, fixture_path } from './ticket_fixture.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';

// Risk: an action that the User blocked or did not answer must never reach the service. The
// connector here is invented, so the test sees each call that arrives.
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const KEY = 'invented-key';
const ADDRESS = 'https://invented.example/mcp';

async function home(programs: Record<string, ServiceProgram> = {}) {
  const f = setup();
  const ticket = create(f.database);
  const conversation_id = 'connections-conversation';
  await f.core.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      account_id: null,
      model: 'model',
      workspace_folder: '/workspace',
      role_materials: new ConversationRoleMaterials({
        role_text: 'Invented employee.',
        identity_environment_variables: [
          ['PLAN_ACTOR', 'worker'],
          ['PLAN_TICKET_ID', ticket.id],
        ],
      }),
    }),
  );
  f.database.write((tx) => {
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]);
    tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES (?,?)', [
      conversation_id,
      ticket.id,
    ]);
  });
  const sent = vi.spyOn(f.core, 'send').mockResolvedValue(new PromptDeliveryStarted());
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(f.database),
  });
  // Each test database is a file in one shared folder, so its connections get their own.
  config.db_path = `${f.database_path}.home/db.sqlite`;
  const child_processes = new ChildProcesses();
  let connector!: InventedConnector;
  const runtime = {
    database: f.database,
    core: f.core,
    config,
    writes: new ConversationHttpWriteScope(),
    child_processes,
    saved_keys: saved_keys_at(f.database, config.db_path, 100),
    now: () => 100,
  };
  const operations = create_connections(
    runtime,
    programs,
    (settings) => (connector = new InventedConnector(settings)),
  );
  const app = await createApp(config, {
    database: f.database,
    areas: [{ prefix: '/api', routes: createConnectionRoutes(operations) }],
  });
  cleanups.push(async () => {
    await app.close();
    await operations.close({ deadline: monotonic_seconds() + 10 });
  });
  const headers = { Authorization: `Bearer ${issue_launch_token(f.database, conversation_id)}` };
  const call = async (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    payload?: object,
  ) => await app.inject({ method, url: '/api/connections' + path, payload });
  const agent = async (path: string, payload: object) =>
    await app.inject({ method: 'POST', url: '/api/connections' + path, payload, headers });
  const connect = async (extra: object = {}) =>
    await call('POST', '/keys', {
      mcp_address: ADDRESS,
      auth_type: 'api_key',
      fields: { apiKey: KEY },
      ...extra,
    });
  const card = async (card_id: string) =>
    JSON.parse(
      f.database.read(
        (sql) =>
          sql.get<{ body: string }>('SELECT body FROM connection_cards WHERE card_id=?', [card_id])!
            .body,
      ),
    );
  return {
    ticket_id: ticket.id,
    f,
    operations,
    connector,
    runtime,
    config,
    sent,
    call,
    agent,
    connect,
    card,
  };
}

test('an action reaches the service only as the permissions of its account say', async () => {
  check_request_words();
  const { f, ticket_id, operations, connector, sent, call, agent, connect, card } = await home();
  connector.accepts = false;
  expect((await connect()).json().error.message).toBe(
    'The service did not answer, or it did not accept this. Check what you entered.',
  );
  expect(connector.logins.size).toBe(0);
  connector.accepts = true;
  // A service that nobody tried yet is not there, until the home has an account of it.
  const untried = { mcp_address: null, service: 'Google Contacts' };
  const offered = async () =>
    (await call('GET', '/catalog'))
      .json()
      .services.some(({ service }: { service: string }) => service === 'googlecontacts');
  expect((await connect(untried)).statusCode).toBe(404);
  expect(
    (await agent('/sign-in-requests', { service: 'googlecontacts', reason: 'x' })).statusCode,
  ).toBe(404);
  expect(await offered()).toBe(false);
  vi.stubEnv('PLAN_SHOW_UNTRIED_SERVICES', '1');
  const older = await connect(untried);
  vi.unstubAllEnvs();
  expect(older.statusCode, older.body).toBe(200);
  expect(await offered()).toBe(true);
  expect((await call('DELETE', `/accounts/${older.json().account_id}`)).statusCode).toBe(200);
  expect(await offered()).toBe(false);
  const connected = await connect();
  expect(connected.statusCode, connected.body).toBe(200);
  const { account_id: account, permission } = connected.json();
  expect(permission).toBe('changes');
  const run = async (tool: string | null, extra: object = {}) =>
    (await agent('/run', { account, tool, input: { text: 'x' }, ...extra })).json();
  const answer = (card_id: string, value: string) =>
    call('POST', `/cards/${card_id}/answer`, { answer: value });

  expect((await run('list_notes')).state).toBe('done');
  const waiting = await run('add_note');
  expect(waiting.state).toBe('waiting');
  expect((await run('add_note')).card_id).toBe(waiting.card_id);
  const unlabelled = await run('unlabelled');
  expect((await card(unlabelled.card_id)).card.effect).toBe('unknown');
  expect(connector.calls).toEqual(['list_notes']);

  // The agent cannot answer its own ask, change its permissions, or turn the switch on.
  expect((await agent(`/cards/${waiting.card_id}/answer`, { answer: 'once' })).statusCode).toBe(
    400,
  );
  expect((await agent('/keys', {})).statusCode).toBe(400);

  await answer(unlabelled.card_id, 'decline');
  await answer(waiting.card_id, 'once');
  await answer(waiting.card_id, 'once');
  await vi.waitFor(async () => expect((await card(waiting.card_id)).card.outcome).toBe('done'));
  await operations.cards.settled();
  expect(connector.calls).toEqual(['list_notes', 'add_note']);
  expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('invented.add_note');
  expect(JSON.stringify(sent.mock.calls)).not.toContain(KEY);

  // A fault after the action began ends the card, and nobody says that the action failed.
  connector.breaks = 'add_note';
  const broken = await run('add_note');
  await answer(broken.card_id, 'once');
  await operations.cards.settled();
  connector.breaks = '';
  expect((await card(broken.card_id)).card.outcome).toBe('unknown');
  expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('It can have happened.');
  connector.calls.pop();

  // "Always allow" opens this one tool and shows the list.
  const again = await run('add_note');
  await answer(again.card_id, 'always');
  await operations.cards.settled();
  expect((await run('add_note')).state).toBe('done');
  // A refusal goes back whole. The account stops only if the service refuses its own check too.
  connector.refuses = 'add_note';
  expect(await run('add_note')).toMatchObject({
    state: 'failed',
    message: 'You cannot read this one.',
    status: 403,
    headers: { 'retry-after': '30', link: expect.stringContaining('rel="next"') },
  });
  expect(operations.accounts.list()[0]!.state).toBe('active');
  connector.refuses = '';
  // Risk: an email that went out reads as failed, and the agent sends it again.
  const provider_error = (status: number, message: string, data?: object) =>
    ({ status, errorCode: 'provider_error', message, ...(data && { data }) }) as const;
  connector.ends = provider_error(500, 'invented is down.', { status: 503 });
  expect(await run('add_note')).toMatchObject({
    code: 'no_answer',
    message: expect.stringMatching(/invented is down\. It can have happened\./),
  });
  // A timeout says nothing about the work, also when the service calls it a refusal.
  for (const refused of [503, 408, 499]) {
    connector.ends = { ...provider_error(502, 'invented is slow.'), refused };
    expect(await run('add_note')).toMatchObject({ code: 'no_answer' });
    expect(await run('list_notes')).toMatchObject({ code: 'provider_error', status: refused });
  }
  connector.ends = provider_error(500, 'invented is down.', { status: 503 });
  expect(await run('list_notes')).toMatchObject({ code: 'provider_error' });
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'none' });
  for (const [method, code] of [
    ['POST', 'no_answer'],
    ['GET', 'provider_error'],
  ])
    expect(await run(null, { input: { method, path: '/notes' } })).toMatchObject({ code });
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'custom' });
  // Risk: a clear refusal reads as an action that can have happened.
  for (const refused of [
    provider_error(400, 'channel_not_found', { status: 400 }),
    provider_error(500, 'invented MCP request failed', { status: 400 }),
    provider_error(500, 'invented MCP tool add_note returned an error: no', { status: 502 }),
    provider_error(500, 'provider network request failed (ENOTFOUND)', { status: 502 }),
  ]) {
    connector.ends = refused;
    expect(await run('add_note')).toMatchObject({
      code: 'provider_error',
      message: refused.message,
    });
  }
  connector.ends = null;
  expect((await run('unlabelled')).state).toBe('waiting');
  const listed = (await call('GET', `/accounts/${account}/tools`)).json();
  expect(listed.account.permission).toBe('custom');
  expect(listed.tools.map((tool: any) => tool.choice)).toEqual(['allow', 'allow', 'allow', 'ask']);

  // Off also stops an ask that waited, and Dangerous mode does not open it.
  const held = await run('unlabelled');
  await call('PATCH', `/accounts/${account}/permissions`, { choices: { unlabelled: 'off' } });
  const before = connector.calls.length;
  expect((await call('PUT', '/dangerous-mode', { enabled: true })).json().enabled).toBe(true);
  await operations.cards.settled();
  expect((await card(held.card_id)).card.outcome).toBe('failed');
  expect((await agent('/run', { account, tool: 'unlabelled', input: {} })).statusCode).toBe(400);
  expect(connector.calls).toHaveLength(before);
  await call('PUT', '/dangerous-mode', { enabled: false });

  // One approval holds for one script, until the script changes.
  const script = { script_id: '/invented/check.py', name: 'check.py', sha256: 'a'.repeat(64) };
  const asked = await run(null, { script });
  // The card of a script shows its name like the other names.
  const odd = await run(null, { script: { ...script, script_id: '/x', name: 'yp.\u202Exe' } });
  expect((await card(odd.card_id)).words.title).toBe('Let the script yp. xe use invented.example');
  expect((await answer(asked.card_id, 'always')).statusCode).toBe(400);
  await answer(asked.card_id, 'once');
  expect((await run(null, { script })).state).toBe('done');
  expect((await run(null, { script: { ...script, sha256: 'b'.repeat(64) } })).state).toBe(
    'waiting',
  );
  // The command of a stage has no chat for a card, so it uses only what needs no answer now.
  const stage_run = (tool: string | null, extra: object = {}) =>
    operations.run(
      { principal: { kind: 'ticket', id: ticket_id }, conversationId: null },
      { account, tool, input: { text: 'x' }, ...extra },
    );
  expect((await stage_run('list_notes')).state).toBe('done');
  expect((await stage_run(null, { script })).state).toBe('done');
  await expect(stage_run(null)).rejects.toThrow('only an agent in its conversation can ask');
  const [approved] = (await call('GET', '')).json().accounts[0].scripts;
  expect(approved).toMatchObject({ name: 'check.py', covers: 'everything', built_in: false });
  const taken = `/accounts/${account}/scripts/${approved.approval_id}`;
  expect((await call('DELETE', taken)).json().scripts).toEqual([]);
  expect((await run(null, { script })).state).toBe('waiting');

  // A script of the home never asks. Only its approval counts, and its own list holds back all else,
  // also a tool that says it reads. An agent cannot use its name.
  const slack = (await connect({ mcp_address: undefined, service: 'slack' })).json<{
    account_id: string;
  }>().account_id;
  const memory = { built_in: 'memory', name: 'Memory' };
  const home_run = (tool: string | null, endpoint = '/auth.test') =>
    operations.run(memory, { account: slack, tool, input: { method: 'GET', endpoint } });
  await call('PATCH', `/accounts/${slack}/permissions`, { permission: 'none' });
  await expect(home_run(null)).rejects.toThrow('not approved');
  const approve = (covers: 'reading' | 'everything') =>
    f.database.write((tx) => operations.permissions.approve_built_in(tx, slack, memory, covers));
  approve('everything');
  await expect(home_run('list_notes')).rejects.toThrow('not in its list');
  approve('reading');
  await call('PATCH', `/accounts/${slack}/permissions`, { permission: 'custom' });
  const off = { choices: { list_conversations: 'off' } };
  // The page of the account shows the memory as a switch, and not as one more script.
  expect((await call('PATCH', `/accounts/${slack}/permissions`, off)).json().scripts).toEqual([]);
  expect((await home_run('list_conversations')).state).toBe('done');
  expect((await home_run(null)).state).toBe('done');
  for (const blocked of ['list_notes', 'add_note'])
    await expect(home_run(blocked)).rejects.toThrow('not in its list');
  await expect(home_run(null, '/chat.delete')).rejects.toThrow('not in its list');
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'changes' });
  const direct = (service: string, endpoint: string, more: object = {}) =>
    is_listed_read('memory', service, 'request', { method: 'GET', endpoint, ...more });
  expect(is_listed_read('memory', 'slack', [], {})).toBe(false);
  const calendar = (name: string) => direct('googlecalendar', `/calendars/${name}/events`);
  expect(calendar('nora%40northwind.example')).toBe(true);
  for (const name of ['..', '%2e%2e', 'a%2Fb', 'a%5cb', '%252e', 'a?b', '%', '', 'a/b'])
    expect([name, calendar(name)]).toEqual([name, false]);
  expect(direct('gmail', '/users/me/labels', { method: 'POST' })).toBe(false);
  expect(
    direct('gmail', '/users/me/labels', { headers: { 'X-HTTP-Method-Override': 'DELETE' } }),
  ).toBe(false);
  for (const name of ['$httpMethod', 'x-http-METHOD', '_Override', 'q'])
    expect([name, direct('gmail', '/users/me/labels', { query: { [name]: 'DELETE' } })]).toEqual([
      name,
      name === 'q',
    ]);
  // Both names of a repository on GitHub have the same reads, and no others.
  for (const repository of ['/repos/nora/site', '/repositories/77']) {
    expect(direct('github', `${repository}/issues`)).toBe(true);
    expect(direct('github', `${repository}/contents/x`)).toBe(false);
    expect(direct('github', `${repository}/issues`, { method: 'POST' })).toBe(false);
  }
  for (const name of ['nora', '77a', '%37', '', '7/7'])
    expect([name, direct('github', `/repositories/${name}/issues`)]).toEqual([name, false]);
  const fireflies = (query: unknown) =>
    direct('fireflies', '/graphql', { method: 'POST', body: { query } });
  expect(fireflies('query A { user { name } } # mutation')).toBe(true);
  for (const text of [
    'mutation { deleteTranscript(id: 1) { id } }',
    'query A { user { name } } mutation B { x }',
    'subscription { x }',
    'not a query',
    ['{ user { name } }'],
  ])
    expect([text, fireflies(text)]).toEqual([text, false]);
  // The home runs its own scripts, so no request can take the name of one and its approval.
  for (const script_id of ['source_1', 'memory']) {
    const of_the_home = { script_id, name: 'Memory', sha256: 'c'.repeat(64) };
    expect(
      (await agent('/run', { account, tool: null, input: {}, script: of_the_home })).statusCode,
    ).toBe(400);
  }
  await check_login_of_a_decision();
});

// Gap: only here does a program of ours, such as `git`, get a login. It signs in with a short code,
// `use` gives the login for one allowed action, and one place decides that a refused login is dead.
test('a program signs in with a short code, and acts only through one allowed use', async () => {
  let approved = false;
  const dead = new Set<string>();
  const ended: string[] = [];
  // The login of `rented` is for the home only.
  let renewed = 0;
  const sent_late: unknown[] = [];
  const tool = (name: string, effect: 'read' | 'change') => ({
    ...{ tool: name, effect },
    ...{ description: '', input_schema: {} },
  });
  const { ticket_id, f, operations, connector, sent, call, agent, card } = await home({
    github: {
      tools: [
        tool('read', 'read'),
        tool('push', 'change'),
        tool('merge_branch', 'change'),
        ...GIT_TOOLS,
      ],
      use_instead: '',
      send: async (login, input) => {
        const value = { ok: true, data: null } as const;
        if (dead.has(login)) return { signed_in: false, pass_on: () => value };
        sent_late.push(input);
        return { signed_in: true, value };
      },
      login_works: async (login) => !dead.has(login),
      facts_for_machine: () => null,
      sign_in: {
        start: async () => ({
          user_code: 'ABCD-1234',
          sign_in_url: 'https://invented.example/device',
          expires_at: 1000,
          poll: async () =>
            approved
              ? { state: 'approved', login: `${KEY}-of-${connector.person}` }
              : { state: 'waiting' },
        }),
        end: async (login) => ended.push(login) < 2,
      },
    },
    rented: {
      ...{ tools: [tool('look', 'read'), tool('rent', 'change')], use_instead: '' },
      send: () => Promise.reject(new Error('no agent')),
      login_works: async (login) => !dead.has(login),
      sign_in: {
        start: async (entered) => ({
          ...{ user_code: '123456', sign_in_url: 'https://invented.example', expires_at: 1000 },
          poll: async () => {
            const login = `${KEY}-rented-${++renewed}`;
            return { state: 'approved', login, person: entered!.email };
          },
        }),
        end: async (login) => ended.push(login) > 0,
      },
      for_the_home_only: {
        ...{ service_name: 'Rented', script: { built_in: 'rent', name: 'Rent' } },
        ...{ renew_after_seconds: 50, billing_address: 'https://invented.example/bill' },
        renew: async () => ({ state: 'renewed', login: `${KEY}-rented-${++renewed}` }),
        task_count: tasks_on,
      },
    },
  });
  // The update leaves this for a home with Projects on GitHub.
  f.database.write((tx) =>
    tx.run(`INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,stopped_at,created_at,updated_at)
      VALUES('left','github','GitHub','github','short_code','none','signed_out',1,1,1)`),
  );
  const sign_in = async (person: string) => {
    connector.person = person;
    approved = false;
    const started = (await call('POST', '/sign-ins', { service: 'github' })).json();
    expect(started).toMatchObject({ user_code: 'ABCD-1234' });
    const read = async () => (await call('GET', '/sign-ins/' + started.attempt_id)).json();
    expect((await read()).state).toBe('waiting');
    approved = true;
    return (await read()).account_id as string;
  };
  const asked = (await agent('/sign-in-requests', { service: 'github', reason: 'Push' })).json();
  expect(await sign_in('mira')).toBe('left');
  expect((await card(asked.card_id)).state).toBe('connected');
  const second = await sign_in('sam');
  expect(second).not.toBe('left');
  const states = () => operations.accounts.list().map(({ name, state }) => [name, state]);
  expect(states()).toEqual([
    ['mira', 'active'],
    ['sam', 'active'],
  ]);
  const saved = f.database.read((sql) => sql.all('SELECT * FROM connection_accounts'));
  expect(JSON.stringify(saved)).not.toContain(KEY);

  const worker = {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: 'connections-conversation',
  } as const;
  const logins: string[] = [];
  const works = async (login: string): Promise<Acted<string>> => {
    logins.push(login);
    return { signed_in: true, value: 'sent' };
  };
  const refuses = async (): Promise<Acted<string>> => ({
    signed_in: false,
    pass_on: () => 'You cannot push here.',
  });
  const push = (
    input: object,
    act = works,
    {
      caller = worker as Caller | null,
      tools = ['read', 'push'],
      after_allow = 'agent_repeats_it' as 'agent_repeats_it' | 'home_does_it',
    } = {},
  ) =>
    operations.use(
      caller,
      { account_id: second, tools, input: { ...input }, after_allow, sign_in_reason: 'To push' },
      act,
    );
  const answer = (used: Awaited<ReturnType<typeof push>>, value: string) => {
    if (used.state !== 'waiting') throw new Error(`the push did not wait: ${used.state}`);
    return call('POST', `/cards/${used.card_id}/answer`, { answer: value });
  };
  expect(await push({ commit: 1 })).toEqual({ state: 'done', value: 'sent' });
  expect(logins.splice(0)).toEqual([`${KEY}-of-sam`]);
  await check_named_is_sent({
    ...{ database: f.database, operations, account_id: second, ctx: worker },
    permit: async (change) => {
      const changed = await call('PATCH', `/accounts/${second}/permissions`, change);
      expect(changed.statusCode, changed.body).toBe(200);
    },
    read_card: card,
  });
  // Regular Staff itself only reads. Its named scripts need an approval.
  await expect(push({}, works, { caller: null })).rejects.toThrow('only reads');
  expect(await push({}, works, { caller: null, tools: ['read'] })).toMatchObject({ value: 'sent' });
  const script = { built_in: 'boxes', name: 'Boxes' };
  expect(await push({}, works, { caller: script })).toMatchObject({ state: 'blocked' });
  f.database.write((tx) =>
    operations.permissions.approve_built_in(tx, second, script, 'everything'),
  );
  expect(await push({}, works, { caller: script })).toMatchObject({ value: 'sent' });
  logins.length = 0;

  // All tools of one push count. After "Allow once" the same push runs again, one time.
  await call('PATCH', `/accounts/${second}/permissions`, { permission: 'changes' });
  const alone = { caller: { ...worker, conversationId: null } };
  expect(await push({ commit: 1 }, works, alone)).toMatchObject({ state: 'blocked' });
  const first = await push({ commit: 1 });
  await answer(first, 'once');
  expect((await push({ commit: 2 })).state).toBe('waiting');
  expect(logins).toEqual([]);
  expect(await push({ commit: 1 })).toMatchObject({ value: 'sent' });
  expect((await push({ commit: 1 })).state).toBe('waiting');
  expect(logins).toHaveLength(1);

  // A pause of the home refuses the question before anything goes out. A push that already runs
  // does not hold the pause back.
  const { write_admission } = f.core;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const long = push({}, async () => (await finished, { signed_in: true, value: 'late' }), {
    tools: ['read'],
  });
  await vi.waitFor(() => expect(write_admission.active).toBe(false));
  write_admission.close('update', 'writes_closed');
  await expect(push({}, works, { tools: ['read'] })).rejects.toThrow('Writes are paused');
  expect(logins).toHaveLength(1);
  write_admission.reopen('update');
  finish();
  expect(await long).toEqual({ state: 'done', value: 'late' });

  // A refusal goes back whole while the login works.
  await call('PATCH', `/accounts/${second}/permissions`, { permission: 'none' });
  expect(await push({}, refuses)).toEqual({ state: 'done', value: 'You cannot push here.' });
  expect(states()[1]).toEqual(['sam', 'active']);
  // The User allows two changes late. The first is sent. Then the login ends before the answer.
  await call('PATCH', `/accounts/${second}/permissions`, { permission: 'changes' });
  const late = { after_allow: 'home_does_it' as const };
  await answer(await push({ issue: 1 }, works, late), 'once');
  await operations.cards.settled();
  expect(sent_late).toEqual([{ issue: 1 }]);
  const [held, after] = [
    await push({ issue: 2 }, works, late),
    await push({ issue: 3 }, works, late),
  ];
  dead.add(`${KEY}-of-sam`);
  for (const waiting of [held, after]) {
    await answer(waiting, 'once');
    await operations.cards.settled();
    expect((await card((waiting as { card_id: string }).card_id)).card).toMatchObject({
      outcome: 'failed',
      failure: expect.stringContaining('the User has the request in the chat'),
    });
    expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('GitHub is signed out');
  }
  expect(sent_late).toHaveLength(1);
  expect(states()[1]).toEqual(['sam', 'signed_out']);
  const requests = f.database.read((sql) =>
    sql.all<{ body: string }>('SELECT body FROM connection_cards').filter(({ body }) => {
      const { state, card } = JSON.parse(body);
      return state === 'pending' && card.type === 'sign_in' && card.account_id === second;
    }),
  );
  expect(requests).toHaveLength(1);
  // A direct push hears the same, and the sign-in opens the account again.
  dead.clear();
  expect(await sign_in('sam')).toBe(second);
  dead.add(`${KEY}-of-sam`);
  await call('PATCH', `/accounts/${second}/permissions`, { permission: 'none' });
  // The answer of the second one comes when the first has stopped the account.
  const one = push({}, refuses);
  const two = push({}, async () => (await one, await refuses()));
  for (const used of await Promise.all([one, two]))
    expect(used).toMatchObject({
      state: 'signed_out',
      message: expect.stringContaining('the User has the request in the chat'),
    });

  const { accounts } = operations;
  expect(await accounts.disconnect(second)).toEqual({ ended: true });
  expect(await accounts.disconnect('left')).toEqual({ ended: false });
  expect(ended).toEqual([`${KEY}-of-sam`, `${KEY}-of-mira`]);
  expect(accounts.list()).toEqual([]);

  // The home alone uses this one. The connector has no copy, and no agent finds the account.
  ended.length = 0;
  const rent = async () => {
    const body = { service: 'rented', client: { email: 'mira@example.com' } };
    const { attempt_id } = (await call('POST', '/sign-ins', body)).json();
    return (await call('GET', '/sign-ins/' + attempt_id)).json().account_id as string;
  };
  const in_connector = connector.logins.size;
  const rented = await rent();
  expect(connector.logins.size).toBe(in_connector);
  // No other machine hears of it.
  const copy = operations.copies.take(ORIGINAL_MAC_MACHINE_ID);
  expect(copy.accounts.map(({ account_id }) => account_id)).not.toContain(rented);
  expect(JSON.stringify(copy)).not.toContain('rented');
  f.database.write((tx) => insert_cloud_computer(tx, rented, 0));
  expect((await call('GET', '')).json()).toMatchObject({
    accounts: [],
    cloud_accounts: [{ account_id: rented, name: 'mira@example.com', task_count: 1 }],
  });
  const run = { account: rented, tool: 'rent', input: {} };
  expect((await agent('/run', run)).statusCode).toBe(404);
  const seen: string[] = [];
  const use = (
    during: () => Promise<unknown> = async () => undefined,
    caller: Caller = { built_in: 'rent', name: 'Rent' },
  ) =>
    operations.use(
      caller,
      {
        ...{ account_id: rented, tools: ['rent'], input: {} },
        ...{ after_allow: 'agent_repeats_it' as const, sign_in_reason: '' },
      },
      async (login): Promise<Acted<string>> => {
        seen.push(login.slice(-1));
        if (seen.length === 1) await during();
        return dead.has(login)
          ? { signed_in: false, pass_on: () => 'refused' }
          : { signed_in: true, value: 'done' };
      },
    );
  await expect(use(undefined, worker)).rejects.toThrow('Only Regular Staff itself');
  expect(seen).toEqual([]);
  // The approval came with the sign-in. A refused login is renewed, and the request goes again.
  dead.add(`${KEY}-rented-1`);
  expect(await use()).toEqual({ state: 'done', value: 'done' });
  expect(seen.splice(0)).toEqual(['1', '2']);
  // A late refusal of the old login must not sign the new one out.
  dead.add(`${KEY}-rented-2`);
  expect(await use(rent)).toEqual({ state: 'done', value: 'done' });
  expect(seen.splice(0)).toEqual(['2', '3']);
  expect(ended.splice(0)).toEqual([`${KEY}-rented-2`]);
  // The login of another person never gets the request of this one.
  const is_of = (person: string) =>
    f.database.write((tx) =>
      tx.run('UPDATE connection_accounts SET provider_account_id=? WHERE account_id=?', [
        person,
        rented,
      ]),
    );
  dead.add(`${KEY}-rented-3`);
  const other_person = async () => (await rent(), is_of('sam@example.com'));
  expect(await use(other_person)).toMatchObject({ state: 'signed_out' });
  expect(seen.splice(0)).toEqual(['3']);
  expect(ended.splice(0)).toEqual([`${KEY}-rented-3`]);
  is_of('mira@example.com');
  // The check renews without the connector, and it stops an account whose login is dead.
  const stop_connector = vi.spyOn(connector, 'call').mockRejectedValue(new Error('connector'));
  const check = async () => {
    f.database.write((tx) => tx.run('UPDATE connection_accounts SET checked_at=NULL'));
    await accounts.check();
    return accounts.cloud()[0]!.state;
  };
  expect(await check()).toBe('active');
  expect(renewed).toBe(5);
  // A disconnect changes nothing while a cloud computer exists. No machine code runs here, so it
  // counts also while it sleeps.
  await expect(accounts.disconnect(rented)).rejects.toThrow('1 Ticket still uses');
  expect(await use()).toEqual({ state: 'done', value: 'done' });
  // A person who can never sign in again can still leave the account.
  dead.add(`${KEY}-rented-6`);
  expect(await check()).toBe('signed_out');
  expect(await accounts.disconnect(rented)).toEqual({ ended: true });
  expect(ended).toEqual([`${KEY}-rented-6`]);
  expect(accounts.cloud()).toEqual([]);
  stop_connector.mockRestore();
});

// Risk: a chart script could pass the permissions, or a night run could wait for an answer that
// nobody sees. The other tests call the service directly, not from the process of a script.
test('a chart script uses a service through the same permissions as its agent', async () => {
  const { f, operations, runtime, connector, config, call, connect } = await home();
  const account: string = (await connect()).json().account_id;
  const { id } = f.database.read((sql) => sql.get<{ id: string }>('SELECT id FROM tickets')!);
  const principal = { kind: 'ticket', id } as const;
  const clock = new TestClock('2026-10-14T12:00:00Z');
  const now = clock.nowUnix();
  const source = f.database.write((tx) =>
    create_source(
      tx,
      {
        name: 'Invented notes',
        scope: { project_id: 'project_vylo', account: 'invented' },
        responsible: principal,
      },
      { principal, now },
    ),
  );
  const submit = (body: string) =>
    f.database.write((tx) =>
      submit_script(
        tx,
        source.id,
        {
          expected_revision: read_source(tx, source.id).source_revision,
          text: `export default async ({service}) => {
            const account = ${JSON.stringify(account)};
            ${body}
          };`,
        },
        { principal, now },
      ),
    );
  const dispatcher = new SourceDispatcher({
    context: {
      database: f.database,
      changes: new ChangeSignal(),
      clock,
      config,
      connections: operations,
      saved_keys: runtime.saved_keys,
      conversationSystem: f.core,
      assert_database_owned() {},
    },
    runtime: new Runtime(),
  });
  cleanups.push(() => dispatcher.stop({ deadline: monotonic_seconds() + 5 }));
  const finish = async (run_id: string) => {
    expect(dispatcher.poll_once()).toEqual([run_id]);
    await dispatcher.settled();
    return f.database.read((sql) => read_run_detail(sql, run_id)).run.failure;
  };
  const run = async (mode: 'test' | 'collection' = 'test') =>
    await finish(
      f.database.write((tx) =>
        request_run(tx, source.id, {
          mode,
          history: null,
          expected_script_revision: read_source(tx, source.id).active_script!.revision,
          principal,
          now,
        }),
      ).id,
    );
  const cards = () =>
    f.database.read((sql) =>
      sql.all<{ card_id: string }>('SELECT card_id FROM connection_cards').map((c) => c.card_id),
    );

  submit(`const {done} = await service(account, 'list_notes');
    if (!done.endsWith('list_notes')) throw new Error('wrong result');`);
  expect(await run()).toBeNull();
  expect(connector.calls).toEqual(['list_notes']);
  expect(cards()).toEqual([]);

  const direct = "await service(account, null, {method: 'GET', endpoint: '/notes'});";
  submit(direct);
  expect(await run()).toMatchObject({
    code: 'needs_user',
    response_body: expect.stringContaining('The User must allow this script first.'),
  });
  await run();
  expect(cards()).toHaveLength(1);
  expect(connector.calls).toEqual(['list_notes']);
  await call('POST', `/cards/${cards()[0]}/answer`, { answer: 'once' });
  await operations.cards.settled();
  expect(await run()).toBeNull();
  expect(connector.calls).toEqual(['list_notes', 'direct']);

  const daily = (date: string) => {
    clock.set(`${date}T12:00:00Z`);
    const local_now = clock.now();
    const slot = source_slot(local_now);
    return f.database.write((tx) => {
      tx.run('UPDATE measure_sources SET enabled=1,local_time=? WHERE id=?', [slot[1], source.id]);
      return admit_scheduled_run(tx, source.id, { local_now, now: clock.nowUnix(), slot }).id;
    });
  };
  const notices = () =>
    f.database.read((sql) =>
      sql
        .all<{ summary: string }>(
          "SELECT summary FROM needs WHERE kind='source_failure_notice' ORDER BY rowid",
        )
        .map(({ summary }) => summary),
    );
  // Risk: a daily run that meets the pause of an update loses its day, or changes something twice.
  const { write_admission } = f.core;
  const paused_after = async (date: string, body: string, last: string) => {
    connector.calls.length = 0;
    submit(`${body} await service(account, 'list_notes');`);
    const id = daily(date);
    const add = connector.calls.push.bind(connector.calls);
    const hook = vi.spyOn(connector.calls, 'push').mockImplementation((called) => {
      if (called === last) write_admission.close('update', 'sealed');
      return add(called);
    });
    expect(dispatcher.poll_once()).toEqual([id]);
    await dispatcher.settled();
    hook.mockRestore();
    expect(connector.calls.at(-1)).toBe(last);
    write_admission.reopen('update');
    return { id, run: f.database.read((sql) => read_run_detail(sql, id)).run };
  };
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'none' });
  const reads = await paused_after(
    '2026-10-15',
    `await service(account, 'list_notes'); ${direct}`,
    'direct',
  );
  expect(reads.run).toMatchObject({ status: 'pending', failure: null });
  write_admission.close('update', 'writes_closed');
  expect(dispatcher.poll_once()).toEqual([]);
  write_admission.reopen('update');
  expect(await finish(reads.id)).toBeNull();
  expect(notices()).toEqual([]);
  for (const [date, change, last] of [
    ['2026-10-16', "await service(account, 'add_note');", 'add_note'],
    ['2026-10-17', direct.replace('GET', 'POST'), 'direct'],
  ] as const) {
    const { run } = await paused_after(date, change, last);
    expect(run).toMatchObject({ status: 'interrupted', failure: { code: 'interrupted' } });
  }
  expect(dispatcher.poll_once()).toEqual([]);
  expect(notices()).toEqual([expect.stringContaining('look there first')]);
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'changes' });
  connector.calls.length = 0;

  // A changed script has no approval, and its night run has no chat to ask in.
  submit(`${direct} // changed`);
  expect(await finish(daily('2026-10-18'))).toMatchObject({
    code: 'needs_user',
    response_body: expect.stringContaining('An agent must run it'),
  });
  expect(cards()).toHaveLength(1);
  expect(connector.calls).toEqual([]);

  // Risk: the agent repairs a script that only waits for the User.
  expect((await run('collection'))?.code).toBe('needs_user');
  connector.accepts = false;
  f.database.write((tx) => tx.run('UPDATE connection_accounts SET checked_at=NULL'));
  await operations.accounts.check();
  submit(`try { await service(account, 'list_notes'); } catch { throw new Error('mine'); }`);
  expect((await run('collection'))?.code).toBe('signed_out');
  expect(notices()).toEqual([
    expect.stringContaining('look there first'),
    expect.stringContaining('An agent must run it'),
    expect.stringContaining('signed out'),
  ]);
  for (const notice of notices()) {
    expect(notice).toContain('The script is fine');
    expect(notice).not.toMatch(/repair/i);
  }
  connector.accepts = true;
  connector.refuses = 'list_notes';
  await connect({ account_id: account });
  submit("await service(account, 'list_notes');");
  expect((await run('collection'))?.code).toBe('service_failed');
  expect(notices()).toHaveLength(4);
  expect(notices()[3]).toMatch(
    /Repair the source script.+words from outside.+You cannot read this one\./s,
  );
});

// Risk: one yes for a script and its account also counts for an account that the card did not show.
test('a watch script asks once, with the account that it uses', async () => {
  const { f, ticket_id, operations, call, connect } = await home();
  const { account_id: account, name } = (await connect()).json();
  const { program } = f.database.read((sql) =>
    sql.get<{ program: string }>('SELECT backend_key AS program FROM conversations')!,
  );
  f.database.write((tx) => choose_program_modes(tx, { [program]: modes_of(program)[0]!.id }, 100));
  const changes = new ChangeSignal();
  const approvals = new CommandApprovals({
    database: f.database,
    changes,
    connections: operations,
    now: () => 100,
  });
  const ctx = {
    principal: { kind: 'ticket', id: ticket_id } as const,
    conversationId: 'connections-conversation',
  };
  const text = `export default async ({ read }) => { await read('${account}', "list_notes"); };`;
  const save = (text: string) =>
    f.database.write((tx) =>
      watches.save(tx, ctx.principal, 'notes', { text, every_minutes: 5 }, 100),
    );
  const read_by = async (script_id: string, text: string) =>
    (
      await operations.run(ctx, {
        ...{ account, tool: 'list_notes', input: {}, only_reads: true },
        script: { script_id, name: 'notes', sha256: watches.text_sha(text) },
      })
    ).state;
  const cards = () =>
    f.database
      .read((sql) => sql.all<{ body: string }>('SELECT body FROM connection_cards ORDER BY rowid'))
      .map(({ body }) => JSON.parse(body));
  const only_card = async () => {
    await approvals.settle();
    const waiting = cards().filter(({ state }) => state === 'pending');
    expect(waiting).toHaveLength(1);
    return waiting[0];
  };
  const answer = (card_id: string, value: string) =>
    call('POST', `/cards/${card_id}/answer`, { answer: value });
  const state = () =>
    f.database.read((sql) =>
      sql.get("SELECT state FROM command_approvals WHERE kind='watch_script' ORDER BY rowid DESC"),
    );
  const approved = () => operations.accounts.show(account).scripts;

  // This read needs no approval, so the card is about the script only.
  const { id } = save(text);
  const first = await only_card();
  expect(first.words.detail).toBe('It runs with full access.');
  const asks = { permission: 'custom', choices: { list_notes: 'ask' } };
  expect((await call('PATCH', `/accounts/${account}/permissions`, asks)).statusCode).toBe(200);
  const second = await only_card();
  expect(second.card.accounts).toMatchObject([{ account_id: account }]);
  expect(second.words).toMatchObject({
    line: 'If the script or an account changes, it asks again.',
    detail: `It runs with full access. It uses ${second.card.accounts[0].service_name}${name ? ` with ${name}` : ''}.`,
  });
  // A press on the screen that did not show the account.
  await answer(first.card_id, 'allow_command');
  expect(state()).toEqual({ state: 'waiting' });
  // The next login can be another person's.
  await connect({ account_id: account });
  await answer(second.card_id, 'allow_command');
  expect(state()).toEqual({ state: 'waiting' });
  expect(approved()).toEqual([]);

  const third = await only_card();
  // The card of a command has its own answer.
  expect((await answer(third.card_id, 'once')).statusCode).toBe(400);
  expect(state()).toEqual({ state: 'waiting' });
  await answer(third.card_id, 'allow_command');
  expect(state()).toEqual({ state: 'allowed' });
  expect(approved()).toMatchObject([{ name: 'notes', covers: 'reading' }]);
  expect(await read_by(id, text)).toBe('done');

  // A changed text asks with one card, also when the earlier text still asks for the account.
  const older = `${text} // older`;
  expect(await read_by(id, older)).toBe('waiting');
  const changed = `${text} // changed`;
  save(changed);
  const again = await only_card();
  expect(again.card).toMatchObject({ type: 'command', accounts: [{ account_id: account }] });
  await answer(again.card_id, 'decline');
  expect(state()).toEqual({ state: 'declined' });
  await approvals.settle();
  expect(cards().filter(({ state }) => state === 'pending')).toEqual([]);
  // The yes for the text before holds.
  expect(await read_by(id, text)).toBe('done');

  // Risk: a service that does not answer holds up the other cards, and an old look undoes a new one.
  let answers!: (none: []) => void;
  const lists = vi
    .spyOn(operations.permissions, 'named_in_script')
    .mockImplementationOnce(() => new Promise((resolve) => (answers = resolve)));
  save(`${text} // slow`);
  const command = {
    text: 'npm test',
    time_limit_seconds: 9,
    secret_names: [],
    safe_to_rerun: true,
  };
  const checks = { before: 'done', label: 'Checks', ownership_mode: 'command', command } as const;
  f.database.write((tx) =>
    edit_ticket(tx, ticket_id, {
      edit: { add_stages: [checks] },
      title_max_chars: 200,
      principal: ctx.principal,
      now: 100,
    }),
  );
  const looks = vi.spyOn(approvals, 'settle');
  approvals.start();
  const shown = () =>
    cards().flatMap(({ state, card }) => (state === 'pending' ? [card.accounts.length] : []));
  await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(1), { timeout: 5_000 });
  await vi.waitFor(() => expect(shown()).toEqual([0]));
  changes.emit();
  await delay(700);
  expect(looks).toHaveBeenCalledTimes(1);
  // The limit ends the wait, and the look after it asks nothing of the service that still waits.
  await vi.waitFor(() => expect(shown()).toEqual([0, 0]), { timeout: 5_000 });
  await vi.waitFor(() => expect(looks.mock.calls.length).toBeGreaterThan(1), { timeout: 5_000 });
  expect(lists).toHaveBeenCalledTimes(1);
  // The late answer starts a new look by itself.
  answers([]);
  await vi.waitFor(() => expect(shown()).toEqual([0, 1]), { timeout: 5_000 });
  approvals.stop();

  // One card that fails does not hold up the next one.
  for (const { card_id } of cards().filter(({ state }) => state === 'pending'))
    await answer(card_id, 'decline');
  save(`${text} // last`);
  const more = { ...checks, label: 'Lint', command: { ...command, text: 'npm run lint' } };
  f.database.write((tx) =>
    edit_ticket(tx, ticket_id, {
      edit: { add_stages: [more] },
      title_max_chars: 200,
      principal: ctx.principal,
      now: 100,
    }),
  );
  vi.spyOn(operations.cards, 'record').mockRejectedValueOnce(new Error('not now'));
  await approvals.settle();
  expect(shown()).toEqual([1]);
  await approvals.settle();
  expect(shown()).toEqual([1, 0]);
});

// Risk: a person copies an address that the page of the service refuses, and is stuck there.
function setup_addresses_are_taken(): void {
  const PATH = '/connections/oauth/callback';
  const gmail = { service: 'gmail', name: 'Gmail', google: true };
  for (const origin of [
    'https://home.example.com',
    'http://localhost:8020',
    'http://127.0.0.1:8020',
  ]) {
    const { steps, setup_problem } = setup_steps(gmail, origin + PATH);
    expect(setup_problem).toBeNull();
    expect(steps.flatMap(({ copy }) => copy ?? [])).toEqual([origin + PATH]);
    expect(steps.filter(({ fields }) => fields)).toHaveLength(1);
    const page = new URL(steps[0]!.page!.address);
    expect(new URL(page.searchParams.get('continue')!).searchParams.get('clientType')).toBe('web');
  }
  for (const origin of [
    'http://home.example.com',
    'https://100.64.0.1',
    'http://100.64.0.1:8020',
    'https://[fd7a::1]',
  ]) {
    const { steps, setup_problem } = setup_steps(gmail, origin + PATH);
    expect(steps).toEqual([]);
    expect(setup_problem).toContain('https address');
  }
  const copied = (service: string) =>
    setup_steps(
      { service, name: service, google: false },
      'https://home.example.com:8443' + PATH,
    ).steps.map(({ copy }) => copy);
  expect(copied('spotify')).toEqual(['https://home.example.com:8443' + PATH]);
  expect(copied('strava')).toEqual(['home.example.com']);
}
test('a refused login and a lost key show signed out, and a new sign-in continues the agent', async () => {
  setup_addresses_are_taken();
  const { ticket_id, f, operations, connector, runtime, config, sent, call, agent, connect, card } =
    await home();
  const { account_id: account, service: name } = (await connect()).json();
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'none' });
  // Risk: a script that watches a service changes something on an account that allows everything.
  const read_only = async (tool: string) =>
    await operations.run(
      { principal: { kind: 'ticket', id: ticket_id }, conversationId: null },
      { account, tool, input: {}, only_reads: true },
    );
  expect((await read_only('list_notes')).state).toBe('done');
  for (const tool of ['add_note', 'unlabelled'])
    await expect(read_only(tool)).rejects.toThrow('can only read');
  expect(connector.calls).toEqual(['list_notes']);
  await connector.stop();
  rmSync(connection_paths(config.db_path).key);

  await operations.accounts.check();
  expect(operations.accounts.list()[0]).toMatchObject({ state: 'signed_out', permission: 'none' });
  expect(await read_only('list_notes')).toMatchObject({ state: 'failed', code: 'signed_out' });
  const asked = (await agent('/sign-in-requests', { service: name, reason: 'Read notes' })).json();
  expect(asked.state).toBe('waiting');
  const next = (await connect({ account_id: account })).json();
  expect(next).toMatchObject({ account_id: account, state: 'active', permission: 'none' });
  expect((await card(asked.card_id)).state).toBe('connected');
  expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('is connected. Continue the work.');

  connector.accepts = false;
  f.database.write((tx) => tx.run('UPDATE connection_accounts SET checked_at=NULL'));
  await operations.accounts.check();
  expect(operations.accounts.list()[0]!.state).toBe('signed_out');

  // A new sign-in can be another person's, so an ask and an unused "Allow once" end.
  connector.accepts = true;
  await connect({ account_id: account });
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'changes' });
  const waits = (await agent('/run', { account, tool: 'add_note', input: {} })).json();
  const allowed = (await agent('/run', { account, tool: null, input: {} })).json();
  await connect({ account_id: account });
  for (const { card_id } of [waits, allowed]) expect((await card(card_id)).state).toBe('canceled');
  expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('it can be another account');

  // Risk: the check signs out an account that the User signed in again after its list was made.
  connector.after_list = () => connect({ account_id: account });
  await operations.accounts.check();
  expect(operations.accounts.list()[0]!.state).toBe('active');

  // After a restore, an old ask ends and each account waits for its own check.
  const old = (await agent('/run', { account, tool: 'add_note', input: {} })).json();
  await mark_restored(connection_paths(config.db_path).directory);
  connector.accepts = false;
  const earlier = connector.calls.length;
  // A stop before the work of the restore is done must not lose it.
  const stopped = vi.spyOn(operations.accounts, 'check').mockRejectedValueOnce(new Error('stop'));
  operations.start_checks();
  await operations.cards.settled();
  expect(unsettled_restore(connection_paths(config.db_path).directory)).not.toBeNull();
  stopped.mockRestore();
  operations.start_checks();
  await vi.waitFor(async () => expect((await card(old.card_id)).state).toBe('canceled'));
  // A program of ours waits too, so it hears that the login is dead and does not send it.
  const program = operations.use(
    null,
    {
      account_id: account,
      tools: ['list_notes'],
      input: {},
      after_allow: 'agent_repeats_it',
      sign_in_reason: 'Read notes',
    },
    async () => ({ signed_in: true, value: 'sent' }),
  );
  await expect(program).rejects.toThrow('is signed out');
  expect((await agent('/run', { account, tool: 'list_notes', input: {} })).json().code).toBe(
    'signed_out',
  );
  expect(connector.calls).toHaveLength(earlier);
  connector.accepts = true;
  await operations.cards.settled();
  expect(unsettled_restore(connection_paths(config.db_path).directory)).toBeNull();

  // A Google setup works for one Google account, so each account signs in with its own.
  const sign_in = async (service: string, person: string, extra: object = {}) => {
    connector.person = person;
    const started = (await call('POST', '/sign-ins', { service, ...extra })).json();
    return (await call('GET', '/sign-ins/' + started.attempt_id)).json().account_id;
  };
  const client = (clientId: string) => ({ client: { clientId, clientSecret: KEY } });
  const ada = await sign_in('gmail', 'ada@invented.example', client('of-ada'));
  await sign_in('gmail', 'ben@invented.example', client('of-ben'));
  expect(await sign_in('gmail', 'ada@invented.example', { account_id: ada })).toBe(ada);
  expect(connector.client).toBe('of-ada');
  // Risk: a login that comes back during a move is saved after the copy, and is lost.
  runtime.core.write_admission.close('move', 'sealed', 'move');
  await expect(operations.accounts.finish_sign_in('?state=x', 'https://h.example')).rejects.toThrow(
    NotTaken,
  );
  runtime.core.write_admission.reopen('move', 'move');
  expect(
    operations.accounts
      .saved_setups('googlecalendar')
      .map((saved) => saved.name)
      .sort(),
  ).toEqual(['ada@invented.example', 'ben@invented.example']);
  const saved = f.database.read((sql) => sql.all('SELECT * FROM connection_accounts'));
  expect(JSON.stringify(saved)).not.toContain(KEY);

  // Risk: a restored database names an older login than the home has, and the good one is deleted.
  const rows = () =>
    f.database.read((sql) =>
      sql.all<{ account_id: string; connector_id: string; state: string }>(
        'SELECT account_id,connector_id,state FROM connection_accounts',
      ),
    );
  const newest = rows().find((row) => row.account_id === ada)!.connector_id;
  f.database.write((tx) =>
    tx.run("UPDATE connection_accounts SET connector_id='replaced' WHERE account_id=?", [ada]),
  );
  connector.logins.set('of-nobody', { ...connector.logins.get(newest)!, person: 'eve@invented' });
  await operations.accounts.check();
  expect(rows().find((row) => row.account_id === ada)).toMatchObject({
    connector_id: newest,
    state: 'active',
  });
  expect(connector.logins.has('of-nobody')).toBe(false);

  // A tool that only reads never asks. An update of the connector can bring a wrong mark, so a
  // person looks at each doubtful one: see tools/doubtful_reads.ts.
  expect(reads_that_nobody_looked_at()).toEqual([]);

  // The real process starts with its own key, opens no port, and lists the tools of a service.
  let process!: ConnectorProcess;
  const real = create_connections(
    runtime,
    {},
    (settings) => (process = new ConnectorProcess(runtime.child_processes, settings)),
  );
  cleanups.push(() => real.close({ deadline: monotonic_seconds() + 10 }));
  const { tools } = await real.tools(ada);
  expect(tools.find(({ tool }) => tool === 'send_email')!.effect).toBe('change');
  await check_connector_borders(process, real.files, { github: MATCHED_TOOLS }, named_tools());
  await check_tool_addresses(runtime.child_processes);
  await check_early_renewal();
  await check_sign_in_faults();
  check_what_travels();
  await check_machine_without_home();
  // Risk: the connector changes a login after a move of the home copied it, or never works again.
  await process.rest();
  expect(
    (await process.call(null, { method: 'GET', path: '/v1/connections', headers: {}, body: null }))
      .status,
  ).toBe(200);
  expect(tool_effect('okta', 'lifecycle_user', 'read', false)).toBe('change');
  expect(statSync(connection_paths(config.db_path).key).mode & 0o777).toBe(0o600);
}, 30_000);

/**
 * An action uses the login that it was asked for. Gap: an account keeps its ID when it gets another
 * login, and the other checks never sign in between a decision and its action.
 */
async function check_login_of_a_decision() {
  const pushed: string[] = [];
  const { ticket_id, f, operations, connector, sent, call, agent, connect, card } = await home({
    github: {
      tools: [{ tool: 'push', effect: 'change', description: '', input_schema: {} }],
      use_instead: '',
      send: async (login) => {
        pushed.push(login);
        return { signed_in: true, value: { ok: true, data: null } };
      },
      login_works: async () => true,
      sign_in: { start: () => Promise.reject(new Error('no code')), end: async () => true },
    },
  });
  const { cards } = operations;
  const again = expect.stringContaining('it can be another account. So this did not happen.');
  const row = (account: string) => operations.accounts.read(account);
  const answer = (card_id: string, value = 'once') =>
    call('POST', `/cards/${card_id}/answer`, { answer: value });
  /** The action waits for the check of its account, and the sign-in comes in that wait. */
  const with_sign_in = async <T>(
    account: string,
    action: () => Promise<T>,
    sign_in: () => Promise<unknown>,
  ): Promise<T> => {
    f.database.write((tx) =>
      tx.run('UPDATE connection_accounts SET checked_at=NULL WHERE account_id=?', [account]),
    );
    let finish!: () => void;
    const check = vi
      .spyOn(operations.accounts, 'check')
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    operations.start_checks();
    const waited = vi.spyOn(operations as any, 'checked');
    const acted = action();
    await vi.waitFor(() => expect(waited).toHaveBeenCalled());
    await sign_in();
    finish();
    const result = await acted;
    await cards.settled();
    check.mockRestore();
    waited.mockRestore();
    return result;
  };
  const { account_id: account } = (await connect()).json();
  const next_login = () => connect({ account_id: account });
  const request = { account, tool: 'add_note', input: { text: 'x' } };

  // Allowed on a card.
  const asked = (await agent('/run', request)).json();
  await with_sign_in(account, () => answer(asked.card_id), next_login);
  expect(connector.used).toEqual([]);
  expect((await card(asked.card_id)).card).toMatchObject({ outcome: 'failed', failure: again });
  expect(JSON.stringify(sent.mock.calls.at(-1))).toContain('So this did not happen.');
  // The agent asks again, and the User decides about the account that is there now.
  const asked_again = (await agent('/run', request)).json();
  await answer(asked_again.card_id);
  await cards.settled();
  expect(connector.used.splice(0)).toEqual([row(account).connector_id]);

  // The login of the answer counts, also if the action starts later.
  const change = cards.change.bind(cards);
  const changed = vi.spyOn(cards, 'change').mockImplementationOnce(async (...settles) => {
    const settled = await change(...settles);
    await next_login();
    return settled;
  });
  const answered = (await agent('/run', request)).json();
  await answer(answered.card_id);
  await cards.settled();
  changed.mockRestore();
  expect(connector.used).toEqual([]);
  expect((await card(answered.card_id)).card).toMatchObject({ outcome: 'failed', failure: again });

  // A question whose sign-in came before its card makes no card.
  const record = cards.record.bind(cards);
  const recorded = vi.spyOn(cards, 'record').mockImplementationOnce(async (...asks) => {
    await next_login();
    return await record(...asks);
  });
  expect((await agent('/run', request)).json()).toMatchObject({ error: { message: again } });
  recorded.mockRestore();

  // The User allows a script while its account gets another login.
  const script = { script_id: '/invented/check.py', name: 'check.py', sha256: 'a'.repeat(64) };
  const of_script = (await agent('/run', { ...request, tool: null, script })).json();
  const close = cards.close_for_account.bind(cards);
  const closed = vi.spyOn(cards, 'close_for_account').mockImplementationOnce(async (...ends) => {
    expect((await answer(of_script.card_id)).statusCode).toBe(200);
    await close(...ends);
  });
  await next_login();
  closed.mockRestore();
  expect(operations.accounts.show(account).scripts).toEqual([]);

  // Allowed without a card, and for a caller that decided earlier.
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'none' });
  const earlier = row(account);
  const refused = await with_sign_in(account, () => agent('/run', request), next_login);
  expect(refused.json()).toMatchObject({ error: { message: again } });
  const worker = {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: 'connections-conversation',
  } as const;
  await expect(operations.run(worker, request, earlier)).rejects.toThrow('another account');
  expect(connector.used).toEqual([]);
  expect((await operations.run(worker, request, row(account))).state).toBe('done');

  // Done by a program. Only a new login of the same known person is good.
  const key = async (apiKey: string, account_id?: string): Promise<string> =>
    (
      await call('POST', '/keys', {
        ...{ service: 'github', auth_type: 'api_key', fields: { apiKey } },
        ...(account_id && { account_id }),
      })
    ).json().account_id;
  const push = async (account_id: string): Promise<string> => {
    const used = await operations.use(
      worker,
      {
        ...{ account_id, tools: ['push'], input: {} },
        ...{ after_allow: 'home_does_it' as const, sign_in_reason: '' },
      },
      async () => ({ signed_in: true, value: null }),
    );
    return used.state === 'waiting' ? used.card_id : used.state;
  };
  const nobody = await key('first');
  await call('PATCH', `/accounts/${nobody}/permissions`, { permission: 'changes' });
  const first = await push(nobody);
  await with_sign_in(
    nobody,
    () => answer(first),
    () => key('second', nobody),
  );
  expect(pushed).toEqual([]);
  expect((await card(first)).card).toMatchObject({ outcome: 'failed', failure: again });
  connector.person = 'sam';
  expect(await key('of-sam', nobody)).toBe(nobody);
  const second = await push(nobody);
  await with_sign_in(
    nobody,
    () => answer(second),
    () => key('new-of-sam', nobody),
  );
  expect(pushed).toEqual(['new-of-sam']);
  expect((await card(second)).card.outcome).toBe('done');
}

/** The home with one connected account, files, and a list of what went out. */
async function home_for_drafts() {
  const made = await home();
  const { operations, connector, runtime, config, ticket_id, connect, agent } = made;
  const account: string = (await connect()).json().account_id;
  const { directory } = connection_paths(config.db_path);
  const went_out: any[] = [];
  const call = connector.call.bind(connector);
  connector.call = async (origin, request) => {
    const answer = await call(origin, request);
    if (request.path === '/v1/actions/invented.add_note' && answer.status === 200)
      went_out.push(JSON.parse(request.body!).input);
    return answer;
  };
  const user = { principal: { kind: 'owner', id: 'owner' }, conversationId: null } as const;
  const worker = {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: 'connections-conversation',
  } as const;
  const draft = async (input: object = { text: 'x' }): Promise<string> => {
    const answer = await agent('/drafts', { account, tool: 'add_note', input });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json().card_id;
  };
  const state = (id: string) => runtime.database.read((sql) => read_draft(sql, id));
  const send = async (id: string) => await (await operations.drafts.send_draft(user, id)).ended;
  return { ...made, account, directory, went_out, user, worker, draft, state, send };
}

// Gap: a draft is the one request that a permission, Dangerous mode or an agent must never release.
test('a draft waits for the User alone, and goes out one time', async () => {
  const { f, operations, call, account, went_out, worker, user, draft, state, send, sent } =
    await home_for_drafts();
  const first = await draft();
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'none' });
  await call('PUT', '/dangerous-mode', { enabled: true });
  const second = await draft({ text: 'second' });
  await operations.cards.settled();
  expect(went_out).toEqual([]);
  expect(f.database.read((sql) => first_waiting(sql, 'connections-conversation'))).toBeNull();
  for (const answer of ['once', 'always'])
    expect((await call('POST', `/cards/${first}/answer`, { answer })).statusCode).not.toBe(200);
  await expect(operations.drafts.send_draft(worker, first)).rejects.toThrow('Only the User');
  expect(went_out).toEqual([]);

  // What the caller adds to the press can stop it, and then nothing goes out.
  await expect(
    operations.drafts.send_draft(user, first, () => {
      throw new Error('another text');
    }),
  ).rejects.toThrow('another text');
  expect(state(first).state).toBe('waits');

  // An Off tool holds the draft back, and says why.
  await call('PATCH', `/accounts/${account}/permissions`, { permission: 'custom' });
  await call('PATCH', `/accounts/${account}/permissions`, { choices: { add_note: 'off' } });
  expect(operations.drafts.block(first)?.reason).toContain('Off');
  await expect(send(first)).rejects.toThrow('Off');
  expect(state(first).state).toBe('waits');
  await call('PATCH', `/accounts/${account}/permissions`, { choices: { add_note: 'allow' } });

  const presses = await Promise.allSettled([send(first), send(first)]);
  expect(presses.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(went_out).toEqual([{ text: 'x' }]);
  expect(state(first)).toMatchObject({ state: 'sent', sent_at: 100 });
  // The part that shows the draft tells the agent, not the door.
  expect(sent).not.toHaveBeenCalled();

  f.database.write((tx) => drop_draft(tx, second));
  await expect(send(second)).rejects.toThrow('changed');

  const last = await draft({ text: 'last' });
  await call('DELETE', `/accounts/${account}`);
  expect(state(last)).toMatchObject({ state: 'ended', reason: expect.stringContaining('disconn') });
  expect(went_out).toHaveLength(1);
});

// Gap: a wrong "failed" lets the User send the same email a second time.
test('a draft without a clear result is unknown, and only a new press sends it again', async () => {
  const {
    f,
    operations,
    agent,
    connector,
    connect,
    account,
    user,
    went_out,
    draft,
    state,
    send,
    config,
  } = await home_for_drafts();
  const refused = await draft();
  connector.refuses = 'add_note';
  expect(await send(refused)).toMatchObject({
    state: 'failed',
    reason: expect.stringContaining('You cannot read this one.'),
  });
  connector.refuses = '';
  const again = f.database.write((tx) => operations.drafts.repeat_draft(tx, refused));
  expect(() => f.database.write((tx) => operations.drafts.repeat_draft(tx, refused))).toThrow();
  expect(went_out).toEqual([]);
  expect((await send(again.card_id)).state).toBe('sent');
  expect(went_out).toHaveLength(1);

  const broken = await draft();
  connector.breaks = 'add_note';
  expect((await send(broken)).state).toBe('unknown');
  connector.breaks = '';

  // The home stops during the sending.
  const stopped = await draft();
  f.database.write((tx) => {
    tx.run("UPDATE connection_cards SET body=json_set(body,'$.state','sending') WHERE card_id=?", [
      stopped,
    ]);
    expect(() => drop_draft(tx, stopped)).toThrow('going out');
    end_interrupted_drafts(tx);
  });
  expect(state(stopped).state).toBe('unknown');
  await expect(send(stopped)).rejects.toThrow('changed');

  // The account stays, but another person can have signed in. The card shows the old one.
  const sign_in = async (person: string) => {
    connector.person = person;
    expect((await connect({ account_id: account })).json().account_id).toBe(account);
  };
  const unknown = async () => {
    const id = await draft();
    connector.breaks = 'add_note';
    expect((await send(id)).state).toBe('unknown');
    connector.breaks = '';
    return id;
  };
  const repeated = async (id: string) =>
    await send(f.database.write((tx) => operations.drafts.repeat_draft(tx, id)).card_id);
  const other = { state: 'ended', reason: expect.stringContaining('it can be another account') };
  for (const person of ['', 'ada@invented.example']) {
    const id = await unknown();
    await sign_in(person);
    expect(await repeated(id)).toMatchObject(other);
  }
  const of_ada = await unknown();
  const during = await draft();
  await sign_in('ada@invented.example');
  expect(went_out).toHaveLength(1);
  expect((await repeated(of_ada)).state).toBe('sent');
  went_out.pop();
  // The press waits for the check of the account, and the sign-in ends in that wait.
  const wait = vi
    .spyOn(operations as any, 'checked')
    .mockImplementationOnce(async () => await sign_in(''));
  expect(await send(during)).toMatchObject(other);
  wait.mockRestore();
  // A press between the stop of the account and the new login.
  const between = await draft();
  const close = operations.cards.close_for_account.bind(operations.cards);
  const gap = vi
    .spyOn(operations.cards, 'close_for_account')
    .mockImplementationOnce(async (...ends) => {
      await expect(send(between)).rejects.toThrow('signed out');
      await close(...ends);
    });
  await sign_in('');
  expect(gap).toHaveBeenCalled();
  gap.mockRestore();
  expect(state(between)).toMatchObject(other);
  await expect(send(between)).rejects.toThrow('changed');
  expect(went_out).toHaveLength(1);

  // A backup can be older than a press.
  const waits = await draft();
  const { directory } = connection_paths(config.db_path);
  await mark_restored(directory);
  await expect(send(waits)).rejects.toThrow('backup');
  // The connector does not start, so the mark stays. The draft is not ready again, and nothing waits.
  const call = connector.call.bind(connector);
  connector.call = async (origin, request) => {
    if (request.path === '/v1/connections') throw new Error('invented fault');
    return await call(origin, request);
  };
  operations.start_checks();
  expect((await agent('/run', { account, tool: 'list_notes', input: {} })).json()).toMatchObject({
    state: 'done',
  });
  await operations.cards.settled();
  expect(unsettled_restore(directory)).not.toBeNull();
  expect(state(waits).state).toBe('unknown');
  await expect(repeated(waits)).rejects.toThrow('backup');
  expect(went_out).toHaveLength(1);
});

// Gap: the connector keeps a file for one day, and a draft can wait longer.
test('a draft keeps its files until it is sent', async () => {
  const { operations, agent, directory, went_out, user, worker, draft, state, send } =
    await home_for_drafts();
  const { file } = (
    await agent('/files', { name: 'a.txt', base64: btoa('invented'), last: true })
  ).json();
  const text = `See /files/connections/${file.fileId}`;
  const id = await draft({ text, attachments: [{ file }] });
  rmSync(join(directory, 'files'), { recursive: true });
  await operations.drafts.tidy();
  expect(state(id).files).toMatchObject([{ name: 'a.txt', byte_count: 8 }]);
  expect(readFileSync(operations.drafts.file(worker, id, 0).path, 'utf8')).toBe('invented');
  const other = { principal: { kind: 'ticket', id: 't_other' }, conversationId: null } as const;
  expect(() => operations.drafts.file(other, id, 0)).toThrow('Only the agent');
  expect((await send(id)).state).toBe('sent');
  const [{ attachments, ...rest }] = went_out;
  expect(rest).toEqual({ text });
  expect(attachments[0].file).toMatchObject({ name: 'a.txt' });
  expect(attachments[0].file.fileId).not.toBe(file.fileId);
  const { path } = operations.drafts.file(user, id, 0);
  await operations.drafts.tidy();
  expect(existsSync(path)).toBe(false);
});
