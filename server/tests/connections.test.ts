import { proto } from 'baileys';
import { whatsapp } from '../people/messages/whatsapp/index.ts';
import { imessage } from '../people/messages/imessage.ts';
import { invented_mac } from '../connections/testing/messages_mac.ts';
import { check_helper_on_a_new_mac } from '../connections/testing/new_mac.ts';
import type { Macs } from '../executor/imessage/channel.ts';
import { card_words } from '../connections/cards/logic/card_words.ts';
import { OlderMessages } from '../connections/messages/older.ts';
import { History, type Entry } from '../connections/messages/history.ts';
import type { OpenDevice, DeviceEvents } from '../connections/messages/index.ts';
import { subagent_key } from '../agent_identity/subagents.ts';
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
import { rmSync, statSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { create_connections } from '../connections/compose.ts';
import { reconcile_running_actions } from '../connections/cards/data.ts';
import { connection_paths } from '../connections/vault.ts';
import { ConnectorProcess } from '../connections/connector/process.ts';
import type { Connector, ConnectorSettings } from '../connections/connector/process.ts';
import { check_sign_in_faults } from '../connections/testing/sign_in_faults.ts';
import { check_shared_sign_in } from '../connections/testing/shared_sign_in.ts';
import { check_early_renewal } from '../connections/testing/early_renewal.ts';
import { check_machine_without_home, check_what_travels } from '../connections/testing/replica.ts';
import { on_a_machine } from '../connections/testing/machine_program.ts';
import { NEAR_DOOR } from '../connections/testing/near_door.ts';
import { agent_response_json } from '../executor/home_agent_writes.ts';
import { MAX_ENVELOPE_BYTES } from '../executor/configuration.ts';
import type { JsonObject, LiveReadRequest } from '../executor/wire.generated.ts';
import { check_connector_borders } from '../connections/testing/connector_borders.ts';
import { check_found_connections } from '../connections/testing/found_connections.ts';
import { found_items } from '../executor/machine/connections/discovery.ts';
import { OldCopies } from '../executor/machine/connections/old_copies.ts';
import { ConnectionReader } from '../executor/machine/connections/reader.ts';
import {
  check_connection_discovery,
  check_old_copies,
  check_waiting_read,
} from '../executor/machine/testing/connection_discovery.ts';
import { is_listed_read, named_tools } from '../connections/permissions/logic/built_in_scripts.ts';
import { check_tool_addresses } from '../connections/testing/plain_addresses.ts';
import { check_request_words } from '../connections/testing/request_words.ts';
import { mark_restored, unsettled_restore } from '../connections/restored.ts';
import { reads_that_nobody_looked_at } from '../connections/tools/doubtful_reads.ts';
import { tool_effect } from '../connections/connector/tool_effect.ts';
import { GitHubClient } from '../github/client.ts';
import { HomeGitHub } from '../github/compose.ts';
import { GIT_TOOLS, MATCHED_TOOLS } from '../github/logic/tools.ts';
import { check_named_is_sent } from '../github/testing/plain_requests.ts';
import { FoundMarks } from '../connections/found_marks.ts';
import { createConnectionRoutes, createSignInReturnRoute } from '../connections/routes.ts';
import { setup_steps } from '../connections/setup_steps.ts';
import type { Acted, Caller, ServiceProgram } from '../connections/contracts.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { insert_cloud_computer, tasks_on } from '../cloud/data.ts';
import type { Database } from '../core/database/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { loadConfig } from '../core/config.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { find_account } from '../connections/accounts/data.ts';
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

async function home(programs: Record<string, ServiceProgram> = {}, open?: OpenDevice, macs?: Macs) {
  const f = setup();
  const ticket = create(f.database);
  const conversation_id = 'connections-conversation';
  await f.core.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      account_id: 'codex',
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
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(f.database),
  });
  // Each test database is a file in one shared folder, so its connections get their own.
  config.db_path = `${f.database_path}.home/db.sqlite`;
  const child_processes = new ChildProcesses();
  let connector!: InventedConnector;
  const runtime = {
    // The real list comes from the database too, and a read inside a read fails.
    macs: macs && { ...macs, list: () => f.database.read(() => macs.list()) },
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
    open,
  );
  const row = { id: 'row', key_state: 'in_env', key_hash: 'print' } as never;
  const found_marks = new FoundMarks({ ask_discovery: async () => ({ connections: [row] }) });
  const app = await createApp(config, {
    database: f.database,
    areas: [
      { prefix: '/api', routes: createConnectionRoutes(operations, found_marks) },
      { prefix: '', routes: createSignInReturnRoute(operations) },
    ],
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
    app,
    headers,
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
  const phone = invented_phone();
  const mac = await invented_mac();
  cleanups.push(async () => mac.close());
  const fixture = await home({}, phone.open, mac.macs);
  const { f, ticket_id, operations, connector, sent, call, agent, connect, card } = fixture;
  {
    // Search must not run a tool, request access or reveal a hidden service before sign-in.
    const results = (await call('GET', '/search?query=what+is+on+my+calendar')).json().services;
    expect(results[0]).toMatchObject({ service: 'googlecalendar', accounts: [] });
    expect(results[0].tools[0].tool).toContain('list_events');
    expect(results.length).toBeLessThanOrEqual(5);
    for (const result of results) expect(result.tools.length).toBeLessThanOrEqual(3);
    // Risk: an answer that the machine program cannot pass on stops it and all its agents.
    const wrong: Record<string, unknown> = {
      '/api/list': [],
      '/api/large': { text: 'x'.repeat(MAX_ENVELOPE_BYTES) },
    };
    const client = {
      read: async ({ path, params }: LiveReadRequest) => {
        if (path in wrong) return wrong[path] as JsonObject;
        const address = path.replace('/api/connections', '');
        const { statusCode, body, headers } = await call(
          'GET',
          `${address}?${new URLSearchParams(params as Record<string, string>)}`,
        );
        return agent_response_json(statusCode, body, headers);
      },
      service_call: async () => [] as unknown as JsonObject,
    };
    await on_a_machine({ connections: NEAR_DOOR, client }, async (command) => {
      const refused = async (message: string, ...words: string[]) => {
        const { exit_code, stderr } = await command(...words);
        expect(exit_code).not.toBe(0);
        expect(stderr).toContain('This machine could not pass on the answer: ' + message);
        expect(stderr.includes('The change can have happened.')).toBe(words[0] === 'service');
        expect(await command('service', 'search', 'what is on my calendar')).toMatchObject({
          exit_code: 0,
          stdout: expect.stringContaining('[googlecalendar] · Needs sign-in'),
        });
      };
      await refused('Invalid IpcResponse: data/result must be object', 'api', 'GET', '/api/list');
      await refused('value exceeds its encoded size limit', 'api', 'GET', '/api/large');
      await refused(
        'Invalid IpcResponse: data/result must be object',
        ...['service', 'run', 'notes', 'add_note'],
      );
    });
    const common = (await call('GET', '/search?query=send+email+Monday')).json().services;
    expect(common.map((hit: { service: string }) => hit.service)).toEqual(
      expect.arrayContaining(['gmail', 'monday']),
    );
    const narrowed = (
      await call('GET', '/search?query=list+events&service=Outlook+Calendar')
    ).json().services;
    expect(narrowed).toHaveLength(1);
    expect(narrowed[0].tools[0].tool).toBe('list_events');
    expect(
      (await call('GET', '/accounts/outlook_calendar/tools?tool=list_events')).json(),
    ).toMatchObject({
      account: null,
      tools: [{ tool: 'list_events', input_schema: expect.any(Object) }],
    });
    expect((await call('GET', '/search?query=contacts&service=googlecontacts')).statusCode).toBe(
      404,
    );
    expect((await call('GET', '/accounts/googlecontacts/tools')).statusCode).toBe(404);
    const chats = (await call('GET', '/search?query=imessage')).json().services;
    expect(chats.find((hit: { service: string }) => hit.service === 'imessage')).toMatchObject({
      accounts: [],
      tools: expect.arrayContaining([
        expect.objectContaining({ tool: 'read_chat', effect: 'read' }),
      ]),
    });
    const preview = (await call('GET', '/accounts/imessage/tools?tool=write_answer')).json();
    expect(preview).toMatchObject({
      account: null,
      tools: [{ tool: 'write_answer', effect: 'change', input_schema: expect.any(Object) }],
    });
    expect(preview.tools[0].input_schema.properties).not.toHaveProperty('message');
    expect(operations.accounts.list()).toEqual([]);
    expect(connector.calls).toEqual([]);
    expect(connector.logins.size).toBe(0);
  }
  await check_helper_on_a_new_mac(f.database, mac);
  await check_imessage(fixture, mac);
  await check_personal_replies(fixture, phone);
  sent.mockClear();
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
  vi.stubEnv('REGULAR_STAFF_SHOW_UNTRIED_SERVICES', '1');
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

  disconnect_names_a_machine_that_is_away(f.database, operations);
  expect((await call('GET', '')).json().accounts[0].disconnect_note).toBeNull();

  // A sub-agent asks in the chat of its agent. One answer never counts for both.
  const asking = 'connections-conversation';
  const subagent_id = 'subagent_00000001';
  const sub_conversation = 'connections-subagent';
  await f.core.start_conversation(
    new ConversationStartRequest({
      conversation_id: sub_conversation,
      account_id: 'codex',
      model: 'model',
      workspace_folder: '/workspace',
    }),
  );
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
      subagent_key(asking, subagent_id),
      sub_conversation,
    ]),
  );
  const own = await run('add_note');
  const of_subagent = await operations.run(
    {
      principal: { kind: 'subagent', id: `${asking}/${subagent_id}` },
      conversationId: sub_conversation,
    },
    { account, tool: 'add_note', input: { text: 'x' } },
  );
  const sub_card = (of_subagent as { card_id: string }).card_id;
  expect(sub_card).not.toBe(own.card_id);
  expect((await card(sub_card)).words.line).toMatch(/^Sub-agent “.*”/);
  expect(
    f.database.read((sql) =>
      sql.get('SELECT conversation_id FROM connection_cards WHERE card_id=?', [sub_card]),
    ),
  ).toEqual({ conversation_id: asking });
  await answer(sub_card, 'once');
  await operations.cards.settled();
  expect((await card(own.card_id)).state).toBe('pending');
  expect(sent.mock.calls.at(-1)![0]).toBe(sub_conversation);
  await answer(own.card_id, 'decline');
  await operations.cards.settled();
  connector.calls.pop();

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
  expect((await card(asked.card_id)).words.parts).toEqual([]);
  // The card of a script shows its name like the other names.
  const odd = await run(null, { script: { ...script, script_id: '/x', name: 'yp.\u202Exe' } });
  expect((await card(odd.card_id)).words.title).toBe(
    'Let the script “yp.[U+202E]xe” use invented.example',
  );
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
  // The real program of GitHub ends the login, and this pretend GitHub confirms only the first.
  const call_github = GitHubClient.prototype.call;
  const pretend_github = vi
    .spyOn(GitHubClient.prototype, 'call')
    .mockImplementation(async function (this: GitHubClient, login, request) {
      if (request.path !== '/credentials/revoke')
        return await call_github.call(this, login, request);
      const { credentials } = JSON.parse(request.body!) as { credentials: string[] };
      return { status: ended.push(...credentials) < 2 ? 202 : 500, text: '', headers: {} };
    });
  cleanups.push(async () => pretend_github.mockRestore());
  const { sign_in: github_sign_in } = new HomeGitHub({
    child_processes: {} as never,
    home_machine: () => null,
  }).program;
  let login_number = '';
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
        tool('merge_pull_request', 'change'),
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
        ...github_sign_in,
        start: async () => ({
          user_code: 'ABCD-1234',
          sign_in_url: 'https://invented.example/device',
          expires_at: 1000,
          poll: async () =>
            approved
              ? { state: 'approved', login: `${KEY}-of-${connector.person}${login_number}` }
              : { state: 'waiting' },
        }),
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

  // Risk: a second sign-in to the same account ends the old login, and at GitHub the new one with it.
  ended.length = 0;
  login_number = '-1';
  const again = await sign_in('sam');
  login_number = '-2';
  expect(await sign_in('sam')).toBe(again);
  expect(ended).toEqual([]);
  await accounts.disconnect(again);
  expect(ended).toEqual([`${KEY}-of-sam-2`]);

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

  const disconnect = (id: string) => call('DELETE', '/accounts/' + id);
  // A stale list can revoke the new login. A late deletion can remove its account and cards.
  for (const wait of ['list', 'delete']) {
    ended.length = 0;
    login_number = '-old';
    const id = await sign_in(wait);
    const old = accounts.read(id).connector_id!;
    let next = '';
    let pending = '';
    const replace = async () => {
      login_number = '-new';
      expect(await sign_in(wait)).toBe(id);
      next = accounts.read(id).connector_id!;
      expect(next).not.toBe(old);
      await call('PATCH', '/accounts/' + id + '/permissions', { permission: 'changes' });
      const action = await operations.use(
        worker,
        {
          account_id: id,
          tools: ['push'],
          input: { wait },
          after_allow: 'agent_repeats_it',
          sign_in_reason: 'To push',
        },
        works,
      );
      if (action.state !== 'waiting') throw new Error('Expected a pending push');
      pending = action.card_id;
    };
    if (wait === 'list') connector.after_list = replace;
    const send = connector.call.bind(connector);
    const calls = vi.spyOn(connector, 'call').mockImplementation(async (origin, request) => {
      const reply = await send(origin, request);
      if (request.method === 'DELETE' && wait === 'delete') await replace();
      return reply;
    });
    const reply = await disconnect(id);
    const deletes = calls.mock.calls.flatMap(([, request]) =>
      request.method === 'DELETE' ? [JSON.parse(request.body!)] : [],
    );
    calls.mockRestore();
    expect.soft(deletes, wait + ' connector').toEqual([{ connectionName: old, revoke: false }]);
    expect.soft(ended, wait + ' service').toEqual([]);
    expect.soft(connector.logins.has(next), wait + ' login').toBe(true);
    expect
      .soft(
        f.database.read((sql) => find_account(sql, id)),
        wait + ' account',
      )
      .toMatchObject({ connector_id: next, state: 'active' });
    expect.soft((await card(pending)).state, wait + ' card').toBe('pending');
    expect.soft(reply.statusCode, wait + ' response').toBe(409);
    expect.soft(reply.json(), wait + ' explanation').toMatchObject({
      error: {
        code: 'revision_conflict',
        message:
          'A new sign-in took over this account. Disconnect did not remove it. The service did not confirm that the old login ended.',
      },
    });
  }

  // Only the request that removed the account can end the login.
  ended.length = 0;
  login_number = '';
  const twice = await sign_in('twice');
  connector.after_list = async () => {
    expect((await disconnect(twice)).json()).toEqual({ disconnected: true, ended: true });
  };
  expect.soft((await disconnect(twice)).statusCode, 'already removed').toBe(404);
  expect.soft(ended, 'one removal').toEqual([`${KEY}-of-twice`]);

  // A short code already out can become a new login during revocation.
  const offered = await sign_in('offered');
  const attempt = (await call('POST', '/sign-ins', { service: 'github' })).json();
  ended.length = 0;
  expect
    .soft((await disconnect(offered)).json(), 'unsafe')
    .toEqual({ disconnected: true, ended: false });
  expect.soft(ended, 'pending sign-in').toEqual([]);
  expect((await call('GET', '/sign-ins/' + attempt.attempt_id)).json()).toMatchObject({
    state: 'failed',
    account_id: null,
  });
  const last = await sign_in('last');

  // During a revocation only the affected sign-in waits, even if the service fails.
  const revoking = Promise.withResolvers<void>();
  const finish_revoke = Promise.withResolvers<void>();
  pretend_github.mockImplementationOnce(async () => {
    revoking.resolve();
    await finish_revoke.promise;
    throw new Error('unconfirmed');
  });
  const removing = disconnect(last);
  await revoking.promise;
  let started = false;
  const next = call('POST', '/sign-ins', { service: 'github' }).then((reply) => {
    started = true;
    return reply;
  });
  expect(await rent()).toBeTruthy();
  expect.soft(started, 'revocation in progress').toBe(false);
  finish_revoke.resolve();
  expect((await removing).json()).toEqual({ disconnected: true, ended: false });
  expect((await next).statusCode).toBe(200);

  // The connector can revoke a Google login shared by two different services.
  connector.person = 'mail';
  const send = connector.call.bind(connector);
  const deleting = Promise.withResolvers<boolean>();
  const fail = Promise.withResolvers<void>();
  const google = vi.spyOn(connector, 'call').mockImplementation(async (origin, request) => {
    if (request.method === 'DELETE') {
      deleting.resolve(JSON.parse(request.body!).revoke);
      await fail.promise;
      return { status: 400, refusal: null, unanswered: false, body: '{}' };
    }
    const reply = await send(origin, request);
    if (request.path.startsWith('/v1/connections/by-id/')) {
      const body = JSON.parse(reply.body);
      body.data.authType = 'oauth2';
      return { ...reply, body: JSON.stringify(body) };
    }
    return reply;
  });
  const mail = (await call('POST', '/sign-ins', { service: 'gmail' })).json();
  const saved_mail = (await call('GET', '/sign-ins/' + mail.attempt_id)).json();
  const remove_mail = disconnect(saved_mail.account_id);
  expect(await deleting.promise).toBe(true);
  const drive = call('POST', '/sign-ins', { service: 'googledrive' });
  await rent();
  expect
    .soft(
      google.mock.calls.some(([, request]) => request.path.endsWith('/googledrive/connect')),
      'Google revocation',
    )
    .toBe(false);
  fail.resolve();
  expect((await remove_mail).statusCode).toBe(400);
  expect((await drive).statusCode).toBe(200);
  google.mockRestore();
  await the_newest_sign_in_counts();
}, 20_000);

/** Risk: an older sign-in or key finishes last. It replaces a newer login or undoes a Disconnect. */
async function the_newest_sign_in_counts() {
  let made = 0;
  const ended: string[] = [];
  const program = (extra: object, sign_in: object = {}): ServiceProgram => ({
    tools: [{ tool: 'look', effect: 'read', description: '', input_schema: {} }],
    use_instead: '',
    send: () => Promise.reject(new Error('no agent')),
    login_works: async () => true,
    sign_in: {
      start: async () => {
        const login = `login-${++made}`;
        return {
          ...{ user_code: '123456', sign_in_url: 'https://invented.example', expires_at: 1000 },
          poll: async () => ({ state: 'approved', login, person: connector.person }),
        };
      },
      end: async (login) => ended.push(login) > 0,
      ...sign_in,
    },
    ...extra,
  });
  // As at GitHub, where the end of a login can end the others, and as at Fly.
  const { f, operations, connector, call, connect } = await home({
    github: program({}, { end_can_end_others: true }),
    rented: program({
      for_the_home_only: {
        ...{ service_name: 'Rented', script: { built_in: 'rent', name: 'Rent' } },
        ...{ renew_after_seconds: 50, billing_address: '', task_count: () => 0 },
        renew: async () => ({ state: 'no_answer' }),
      },
    }),
  });
  const { accounts } = operations;
  const start = async (service: string): Promise<string> =>
    (await call('POST', '/sign-ins', { service })).json().attempt_id;
  const finish = async (attempt: string) => (await call('GET', '/sign-ins/' + attempt)).json();
  const key = async (apiKey: string) =>
    await call('POST', '/keys', { service: 'github', auth_type: 'api_key', fields: { apiKey } });
  const login_of = async (account_id: string) => {
    const action = { account_id, tools: ['look'], input: {}, sign_in_reason: '' };
    const used = await operations.use(
      null,
      { ...action, after_allow: 'agent_repeats_it' },
      async (login) => ({ signed_in: true, value: login }),
    );
    return used.state === 'done' ? used.value : used.state;
  };
  /** The home has the new login of `ask`, and waits for the connector until `meanwhile` is done. */
  const late = async <T>(ask: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> => {
    const real = connector.call.bind(connector);
    const [held, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let holds = true;
    const calls = vi.spyOn(connector, 'call').mockImplementation(async (origin, request) => {
      if (holds && request.path.startsWith('/v1/connections/by-id/')) {
        holds = false;
        held.resolve();
        await answer.promise;
      }
      return await real(origin, request);
    });
    const asked = ask();
    await held.promise;
    await meanwhile();
    answer.resolve();
    const result = await asked;
    calls.mockRestore();
    return result;
  };
  const stays_away = 'You disconnected this account in the meantime, so it stays disconnected.';

  connector.person = 'mira';
  for (const service of ['github', 'rented']) {
    ended.length = 0;
    const [older, newer] = [await start(service), await start(service)];
    const { account_id } = await finish(newer);
    expect(await finish(older)).toMatchObject({ state: 'connected', account_id });
    expect(await login_of(account_id)).toBe(`login-${made}`);
    // Only the older one ends at the service, and only where the newer one surely goes on.
    expect(ended.splice(0)).toEqual(service === 'github' ? [] : [`login-${made - 1}`]);
    expect(connector.logins.size).toBe(service === 'github' ? 1 : 0);

    const open = await start(service);
    await accounts.disconnect(account_id);
    ended.length = 0;
    expect(await finish(open)).toMatchObject({ state: 'failed', message: stays_away });
    expect([...accounts.list(), ...accounts.cloud()]).toEqual([]);
    expect(ended.splice(0)).toEqual(service === 'github' ? [] : [`login-${made}`]);
    const after = (await finish(await start(service))).account_id;
    expect(await login_of(after)).toBe(`login-${made}`);
    await accounts.disconnect(after);
    expect(connector.logins.size).toBe(0);
  }

  // The newer one comes after the service answered, directly before the save.
  const attempts = [await start('github'), await start('github')];
  const both = await late(
    () => finish(attempts[0]!),
    () => finish(attempts[1]!),
  );
  expect(both.state).toBe('connected');
  expect(await login_of(both.account_id)).toBe(`login-${made}`);
  // A key and a sign-in, in both orders.
  const older_key = await late(
    () => key('older-key'),
    async () => await finish(await start('github')),
  );
  expect(older_key.json()).toMatchObject({ account_id: both.account_id, state: 'active' });
  expect(await login_of(both.account_id)).toBe(`login-${made}`);
  const older_sign_in = await start('github');
  expect(
    await late(
      () => finish(older_sign_in),
      () => key('newer-key'),
    ),
  ).toMatchObject({ state: 'connected', account_id: both.account_id });
  expect(await login_of(both.account_id)).toBe('newer-key');
  expect(connector.logins.size).toBe(1);
  const undone = await late(
    () => key('older-key'),
    () => accounts.disconnect(both.account_id),
  );
  expect(undone.statusCode).toBe(400);
  expect(undone.json().error.message).toBe(stays_away);
  expect(accounts.list()).toEqual([]);
  expect(connector.logins.size).toBe(0);

  // Two people at one service, at the same time.
  const of_mira = await start('github');
  const mira = await late(
    () => finish(of_mira),
    async () => {
      connector.person = 'sam';
      expect((await finish(await start('github'))).state).toBe('connected');
    },
  );
  expect(mira.state).toBe('connected');
  expect(
    accounts
      .list()
      .map(({ name, state }) => [name, state])
      .sort(),
  ).toEqual([
    ['mira', 'active'],
    ['sam', 'active'],
  ]);

  // The User signs in again while the Disconnect waits for the connector.
  ended.length = 0;
  connector.person = 'mira';
  connector.after_list = async () => await finish(await start('github'));
  const conflict = await call('DELETE', '/accounts/' + mira.account_id);
  expect.soft(conflict.statusCode, 'newest sign-in').toBe(409);
  expect.soft(conflict.json().error?.code, 'newest sign-in').toBe('revision_conflict');
  expect(await login_of(mira.account_id)).toBe(`login-${made}`);
  expect(ended).toEqual([]);

  // A service without a name for the person: a sign-in to the same account in the list.
  connector.person = '';
  const { account_id } = (await connect()).json();
  const again = () => connect({ account_id });
  let newest: string | null = null;
  const unnamed = await late(again, async () => {
    await again();
    newest = accounts.read(account_id).connector_id;
  });
  expect(unnamed.json()).toMatchObject({ account_id, state: 'active' });
  expect(accounts.read(account_id).connector_id).toBe(newest);
  const gone = await late(again, () => accounts.disconnect(account_id));
  expect(gone.json().error.message).toBe(stays_away);

  // The connector does not remove the older login. The check must not give it to the account.
  connector.person = 'ada';
  const ada = (await connect()).json().account_id as string;
  const older = await late(connect, async () => {
    await connect();
    vi.spyOn(connector.logins, 'delete').mockImplementationOnce(() => {
      throw new Error('The connector is away.');
    });
  });
  expect(older.json()).toMatchObject({ account_id: ada, state: 'active' });
  const of_ada = () => [...connector.logins.values()].filter(({ person }) => person === 'ada');
  expect(of_ada()).toHaveLength(2);
  connector.logins.delete(accounts.read(ada).connector_id!);
  f.database.write((tx) =>
    tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id=?", [ada]),
  );
  await accounts.check();
  expect(accounts.read(ada).state).toBe('signed_out');
  expect(of_ada()).toEqual([]);
}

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
  expect(first.words.line).toBe('With full access.');
  const asks = { permission: 'custom', choices: { list_notes: 'ask' } };
  expect((await call('PATCH', `/accounts/${account}/permissions`, asks)).statusCode).toBe(200);
  const second = await only_card();
  expect(second.card.accounts).toMatchObject([{ account_id: account }]);
  expect(second.words).toMatchObject({
    line: 'With full access.',
    parts: [{ row: second.card.accounts[0].service_name, v: name ?? account }, { code: text }],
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

// Risk: the User disconnects a key, and does not hear that a lost computer can go on with it.
function disconnect_names_a_machine_that_is_away(
  database: Database,
  { accounts, copies }: ConnectionOperations,
): void {
  const DAY = 24 * 60 * 60_000;
  const NOW = 100_000;
  const mac =
    'Mac 1 is away. Its agents can use this account until it is back, for seven days at most.';
  const key = accounts.list()[0]!.account_id;
  const run = (text: string, ...values: (string | number)[]) =>
    database.write((tx) => tx.run(text, values));
  const add = (id: string, service: string, person: string) =>
    run(
      `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,connector_id,provider_account_id,auth_type,permission,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'oauth2','none','active',0,0)`,
      ...[id, service, service, service, id, person],
    );
  const copy = (machine: string, account_id: string) =>
    run("INSERT INTO connection_copies VALUES(?,?,'any',NULL,0)", machine, account_id);
  const last_contact = (at_ms: number) =>
    run('UPDATE machine_presence SET last_contact_at_ms=?,last_lease_at_ms=?', at_ms, at_ms);
  const notes = () =>
    Object.fromEntries(
      copies
        .with_disconnect_notes(accounts.list())
        .map(({ account_id, disconnect_note }) => [account_id, disconnect_note]),
    );
  for (const [id, name] of [
    ['far', 'Mac 1'],
    ['far_too', 'Studio'],
  ] as const) {
    run(
      "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,?,'server','cyan',0)",
      id,
      name,
    );
    run('INSERT INTO machine_presence(machine_id) VALUES(?)', id);
  }
  // Google ends a sign-in at once. Nobody can end a sign-in of Airtable, or a key.
  add('google', 'gmail', 'mira');
  add('airtable', 'airtable', 'mira of Airtable');
  for (const id of [key, 'google', 'airtable']) copy('far', id);
  last_contact(NOW - DAY);
  expect(notes()).toEqual({ [key]: mac, google: null, airtable: mac });
  for (const without of [NOW, NOW - 8 * DAY]) {
    last_contact(without);
    expect(notes()).toEqual({ [key]: null, google: null, airtable: null });
  }
  // A login at Google stays while another account is the same person.
  last_contact(NOW - DAY);
  add('drive', 'googledrive', 'mira');
  copy('far', 'drive');
  copy('far_too', 'google');
  expect(notes()).toMatchObject({
    google: expect.stringMatching(/^Mac 1 and Studio are away/),
    drive: mac,
  });
  copy('far_too', key);
  expect(notes()[key]).toBe(
    'Mac 1 and Studio are away. Their agents can use this account until they are back, for seven days at most.',
  );
  run("DELETE FROM connection_accounts WHERE service IN ('gmail','airtable','googledrive')");
  run("DELETE FROM connection_copies WHERE machine_id IN ('far','far_too')");
}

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
// Risk: the account check gets the same refusal as the action, even with a valid login.
async function check_disabled_google_api(
  { f, operations, connector, call, agent }: Awaited<ReturnType<typeof home>>,
  account: string,
) {
  const address =
    'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=123456';
  const refused = (url: string) => ({
    status: 403,
    refused: 403,
    errorCode: 'authorization_failed',
    message: `Google Search Console API has not been used in project 123456 before or it is disabled. Enable it by visiting ${url} then retry.`,
  });
  const run = async () => (await agent('/run', { account, tool: 'list_notes', input: {} })).json();
  connector.ends = refused(address);
  f.database.write((tx) =>
    tx.run('UPDATE connection_accounts SET checked_at=NULL WHERE account_id=?', [account]),
  );
  await operations.accounts.check();
  expect(operations.accounts.read(account).state).toBe('active');
  const error = await run();
  expect(error).toMatchObject({ status: 403, message: expect.stringContaining(address) });
  expect(error.message).toContain('Google Search Console API is off');
  const listed = async () =>
    (await call('GET', ''))
      .json()
      .accounts.find((row: { account_id: string }) => row.account_id === account);
  expect((await listed()).google_api?.address).toBe(address);
  expect((await agent(`/accounts/${account}/check`, {})).statusCode).toBe(400);
  expect((await call('POST', `/accounts/${account}/check`, {})).json()).toEqual({ checked: true });
  expect((await listed()).google_api?.address).toBe(address);
  connector.ends = refused('https://console.cloud.google.com.example.org/off');
  expect((await run()).message).not.toContain('example.org');
  expect((await listed()).google_api?.address).toBeNull();
  connector.ends = null;
  expect((await call('POST', `/accounts/${account}/check`, {})).statusCode).toBe(200);
  expect((await listed()).google_api).toBeUndefined();
  connector.ends = {
    ...refused(address),
    message: 'Request had insufficient authentication scopes.',
  };
  await run();
  expect((await listed()).state).toBe('active');
  connector.ends = null;
  connector.accepts = false;
  await run();
  expect((await listed()).state).toBe('signed_out');
}

test('a refused login and a lost key show signed out, and a new sign-in continues the agent', async () => {
  setup_addresses_are_taken();
  const fixture = await home();
  const { ticket_id, f, operations, connector, runtime, config, sent, call, agent, connect, card } =
    fixture;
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
  const sign_in = async (service: string | undefined, person: string, extra: object = {}) => {
    connector.person = person;
    const started = (await call('POST', '/sign-ins', { service, ...extra })).json();
    return (await call('GET', '/sign-ins/' + started.attempt_id)).json().account_id;
  };
  const client = (clientId: string) => ({ client: { clientId, clientSecret: KEY } });
  // Risk: the browser of a person opens an address that their iPhone app does not have.
  for (const [header, scheme, address] of [
    ['x-panels-client', {}, 'panels://'],
    ['x-regular-staff-client', { address_scheme: 'regularstaff' }, 'regularstaff://'],
  ] as const) {
    const phone = { kind: 'ios', device_id: 'phone', version: '1', build: 99999, ...scheme };
    await fixture.app.inject({
      method: 'POST',
      url: '/api/connections/sign-ins',
      headers: { [header]: JSON.stringify(phone) },
      payload: { service: 'gmail', return_to: 'iphone_app', ...client('of-ada') },
    });
    const back = await fixture.app.inject({ url: '/connections/oauth/callback?state=x' });
    expect(back.headers.location).toBe(address + 'connections/sign-in-returned');
  }
  const ada = await sign_in('gmail', 'ada@invented.example', client('of-ada'));
  await sign_in('gmail', 'ben@invented.example', client('of-ben'));
  expect(await sign_in('gmail', 'ada@invented.example', { account_id: ada })).toBe(ada);
  expect(connector.client).toBe('of-ada');
  // An MCP server names no person. Its account keeps the mark of its row, also after a new sign-in.
  const mark_of = (account_id: string) => operations.accounts.read(account_id).provider_account_id;
  const mcp_address = 'https://rows.invented.example/mcp';
  const found = { machine_id: 'air', id: 'row' };
  const of_row = await sign_in(undefined, '', { mcp_address, found });
  expect(mark_of(of_row)).toBe('mcp-key:air/print');
  expect(await sign_in(undefined, '', { mcp_address, account_id: of_row })).toBe(of_row);
  expect(mark_of(of_row)).toBe('mcp-key:air/print');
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

  const search = await sign_in('google_search_console', 'ada@invented.example', { setup_of: ada });
  await check_disabled_google_api(fixture, search);
  connector.accepts = true;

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
  check_connection_discovery();
  await check_waiting_read();
  await check_old_copies();
  await check_found_connections(runtime, ({ account_home, environment }) => {
    const reader = new ConnectionReader(account_home, environment);
    const copies = new OldCopies({
      ...{ file: join(account_home, 'old-copies.json'), account_home, reader },
      ...{ keeping_programs: async () => [], runs: () => [] },
    });
    return {
      list: async () => ({
        connections: await copies.describe(found_items((await copies.look()).servers, [])),
      }),
      copy: (id, revision) => reader.copy(id, revision),
    };
  });
  await check_tool_addresses(runtime.child_processes);
  await check_early_renewal();
  await check_sign_in_faults();
  await check_shared_sign_in();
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
}, 120_000);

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

// An approval for another version of a message, or a duplicate press, must never reach the phone.
async function check_personal_replies(
  { call, agent, card, operations, f, config, ticket_id }: Awaited<ReturnType<typeof home>>,
  phone: ReturnType<typeof invented_phone>,
) {
  const { send, close } = phone;
  const link = async () => {
    const start = await call('POST', '/sign-ins', { service: 'whatsapp_personal' });
    expect(start.json().user_code).toBe('invented');
    const connected = await call('GET', '/sign-ins/' + start.json().attempt_id);
    expect(connected.json().state).toBe('connected');
    return connected.json().account_id as string;
  };
  const discover = async (query: string) => {
    const found = (await call('GET', '/search?query=' + encodeURIComponent(query))).json();
    return found.services.find((hit: { service: string }) => hit.service === 'whatsapp_personal');
  };
  const preview = await discover('whatsapp');
  expect(preview.accounts).toEqual([]);
  expect(preview.tools).toContainEqual(
    expect.objectContaining({ tool: 'read_chat', effect: 'read' }),
  );
  expect(
    (await call('GET', '/accounts/whatsapp_personal/tools?tool=write_answer')).json(),
  ).toMatchObject({
    account: null,
    tools: [{ tool: 'write_answer', effect: 'change', input_schema: expect.any(Object) }],
  });
  const account = await link();
  const after = await discover('read my chats');
  expect(after.accounts).toMatchObject([{ account_id: account }]);
  expect(after.tools).toContainEqual(expect.objectContaining({ tool: 'read_chat' }));
  const peer = { chat: 'chat-a', recipient: '+12025550111', name: 'Alex', unread: 2 };
  const question = {
    chat: peer.chat,
    message: 'first',
    original: 'Morning or afternoon?',
    fromMe: false,
    at: 1,
  };
  const group = { chat: 'group', group: true, name: 'Team', recipient: 'group' };
  const contact = { chat: 'contact', contactOnly: true, name: 'Pat', recipient: '+12025550122' };
  const me = { chat: 'own', self: true, recipient: phone.number, name: 'Message yourself' };
  const history = () =>
    phone.events().save({
      contacts: [peer, group, contact, me],
      messages: [
        question,
        { ...question, message: 'followup', original: 'Afternoon', fromMe: true, at: 3 },
        { ...question, chat: group.chat, message: 'group-message', sender: 'Alex', at: 2 },
      ],
    });
  history();
  history();
  const run = async (tool: string | null, input: object = {}) =>
    agent('/run', { account, tool, input });
  const read = async () => (await run('read_chat', { chat: question.chat })).json();
  const write = async (text: string) =>
    (await run('write_answer', { chat: question.chat, message: question.message, text })).json()
      .card_id as string;
  const answer = async (id: string, value = 'once') =>
    call('POST', '/cards/' + id + '/answer', { answer: value });
  expect((await run('list_chats')).json().result.chats).toMatchObject([me, peer, group]);
  expect((await run('list_contacts', { query: 'PAT' })).json().result.chats).toMatchObject([
    contact,
  ]);
  // A phone can sleep through the first history request. A delayed result must still count.
  const fetch = vi.fn(async () => {});
  let first = question;
  const older = new OlderMessages(() => first, fetch);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    phone.older.mockImplementation(async (item) => older.request(item));
    const page = (await read()).result;
    expect(page.messages).toMatchObject([{ fromMe: true }, question]);
    expect(page.older).toContain('have not arrived yet');
    vi.advanceTimersByTime(4 * 60 * 60 * 1000);
    const before = fetch.mock.calls.length;
    expect(before).toBeGreaterThan(1);
    older.available();
    expect(fetch).toHaveBeenCalledTimes(before + 1);
    first = { ...question, message: 'older', original: 'Before', at: 0 };
    phone.events().save({ messages: [first] });
    older.available();
    vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(fetch).toHaveBeenCalledTimes(before + 1);
  } finally {
    phone.older.mockReset();
    older.close();
    vi.useRealTimers();
  }
  expect((await read()).result.messages.at(-1)).toMatchObject(first);
  expect(send).not.toHaveBeenCalled();
  expect((await run('search_messages', { query: 'morning' })).json().result.messages).toMatchObject(
    [{ chat: group.chat }, question],
  );
  expect((await run(null, { method: 'POST' })).statusCode).toBe(400);
  expect(
    (await run('write_answer', { chat: 'unknown', message: 'first', text: 'Hi' })).statusCode,
  ).toBe(400);
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'custom' });
  await call('PATCH', '/accounts/' + account + '/permissions', { choices: { read_chat: 'off' } });
  expect((await run('read_chat', { chat: question.chat })).statusCode).toBe(400);
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'changes' });
  const canceled = await write('Cancel this.');
  await answer(canceled, 'decline');
  await answer(canceled);
  expect(send).not.toHaveBeenCalled();
  const directory = connection_paths(config.db_path).directory;
  const fileId = '0'.repeat(32) + '.jpg';
  mkdirSync(directory + '/files', { recursive: true });
  const path = directory + '/files/' + fileId;
  writeFileSync(path, 'before');
  f.database.write((tx) =>
    tx.run(
      "INSERT INTO connection_files(file_id,owner_kind,owner_id,name,created_at) VALUES(?,'ticket',?,'example.jpg',100)",
      [fileId, ticket_id],
    ),
  );
  const photo = (await run('write_answer', { chat: group.chat, fileId, format: 'photo' })).json()
    .card_id;
  expect(JSON.parse((await card(photo)).card.input)).toMatchObject({
    name: group.name,
    filename: 'example.jpg',
    format: 'photo',
    fileId,
  });
  writeFileSync(path, 'after');
  await answer(photo);
  await operations.cards.settled();
  expect(send).not.toHaveBeenCalled();
  const previous = await write('Morning.');
  const next = await write('Afternoon.');
  expect(next).not.toEqual(previous);
  expect(await write('Afternoon.')).toEqual(next);
  expect(JSON.parse((await card(next)).card.input)).toMatchObject({
    from: phone.number,
    to: peer.recipient,
    name: peer.name,
    original: question.original,
    reply: 'Afternoon.',
  });
  expect((await agent('/cards/' + next + '/answer', { answer: 'once' })).statusCode).toBe(400);
  expect((await card(previous)).state).toBe('pending');
  await answer(previous);
  await operations.cards.settled();
  expect(send).not.toHaveBeenCalled();
  await Promise.all([answer(next), answer(next)]);
  await operations.cards.settled();
  expect(send.mock.calls).toMatchObject([
    [question.chat, 'Afternoon.', peer.recipient, { quote: question }],
  ]);
  const stale = await write('One.');
  question.original = 'Changed';
  history();
  await answer(stale);
  await operations.cards.settled();
  expect(send).toHaveBeenCalledTimes(1);
  send.mockResolvedValueOnce('unknown').mockRejectedValueOnce(Error('Device stopped during send'));
  for (const text of ['Two.', 'Another.']) {
    const uncertain = await write(text);
    await answer(uncertain);
    await operations.cards.settled();
    await answer(uncertain);
    expect((await card(uncertain)).card.outcome).toBe('unknown');
  }
  phone.running = false;
  expect((await read()).message).toContain('link and chat history are saved');
  expect(operations.accounts.show(account).state).toBe('active');
  expect(operations.accounts.show(account).unavailable).toBe(true);
  await operations.accounts.check();
  expect(operations.accounts.show(account).unavailable).toBeFalsy();
  expect((await read()).result.messages.at(-1)).toMatchObject(first);
  expect(send).toHaveBeenCalledTimes(3);
  // Restore exactly the row left by a crash after the approval commit, before dispatch.
  const interrupted = await write('Before restart.');
  f.database.write((tx) => {
    tx.run(
      "UPDATE connection_cards SET body=json_set(body,'$.state','allowed_once','$.card.outcome','running') WHERE card_id=?",
      [interrupted],
    );
    reconcile_running_actions(tx);
  });
  await answer(interrupted);
  expect((await card(interrupted)).card.outcome).toBe('unknown');
  const expired = await write('Before a new link.');
  expect(await link()).toBe(account);
  history();
  await answer(expired);
  await operations.cards.settled();
  expect(send).toHaveBeenCalledTimes(3);
  const draft = (chat: string) => run('write_answer', { chat, text: 'Test' });
  const pending = (await draft(group.chat)).json().card_id;
  await call('PUT', '/dangerous-mode', { enabled: true });
  await operations.cards.settled();
  expect((await card(pending)).card.outcome).toBe('done');
  expect((await draft(me.chat)).json().result.sent).toBe(true);
  await call('PUT', '/dangerous-mode', { enabled: false });
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'custom' });
  await call('PATCH', '/accounts/' + account + '/permissions', {
    choices: { write_answer: 'allow' },
  });
  expect((await draft(contact.chat)).json().result.sent).toBe(true);
  expect(send.mock.calls.slice(-3).map((call) => call[0])).toEqual(['group', 'own', 'contact']);
  const people = whatsapp(operations, account, {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: 'connections-conversation',
  });
  await expect(people.readSince(null)).rejects.toThrow(/not approved/);
  f.database.write((tx) =>
    operations.permissions.approve_built_in(
      tx,
      account,
      { built_in: 'people', name: 'People' },
      'reading',
    ),
  );
  const start = await people.readSince(null);
  expect(start.messages).toEqual([]);
  const hidden = { chat: '12345@lid', recipient: '12345@lid', name: 'Sam' };
  phone.events().save({
    contacts: [hidden],
    messages: [
      {
        ...question,
        chat: group.chat,
        message: 'unknown',
        sender: 'Alex',
        raw: Buffer.from(
          proto.WebMessageInfo.encode({
            key: { participant: '5678@lid' },
            pushName: 'Alex',
            message: { conversation: question.original },
          }).finish(),
        ).toString('base64'),
      },
      { ...question, chat: hidden.chat, message: 'hidden' },
      { ...question, message: 'direct' },
    ],
  });
  const sample = await people.readSince(start.mark);
  expect(sample.messages).toMatchObject([
    { from: { name: 'Alex', address: '' }, to: [{ address: '' }], group: 'Team', at: 1000 },
    { conversation: hidden.chat, from: { name: 'Sam', address: '' } },
    { from: { address: peer.recipient } },
  ]);
  expect((await people.older([hidden.chat, group.chat], null)).messages).toEqual([]);
  phone.numbers.set(hidden.chat, '+12025550123');
  phone.numbers.set('5678@lid', '+12025550124');
  const resolved = await people.older([...phone.numbers.values()], null);
  expect(resolved.messages).toMatchObject([
    { id: 'hidden', from: { name: 'Sam', address: '+12025550123' } },
    { id: 'unknown', from: { name: 'Alex', address: '+12025550124' } },
  ]);
  const raw = Buffer.from(
    proto.WebMessageInfo.encode({
      key: { participant: '12025550111@s.whatsapp.net' },
      message: {
        documentMessage: {
          mimetype: 'text/plain',
          fileLength: 6,
          contextInfo: { stanzaId: 'group-message' },
        },
      },
    }).finish(),
  ).toString('base64');
  const late = {
    ...question,
    chat: group.chat,
    message: 'late',
    at: 0,
    attachment: 'example.txt',
    raw,
  };
  phone.events().save({ messages: [late] });
  const received = await people.readSince(sample.mark);
  expect(received.messages).toMatchObject([
    {
      account,
      id: 'late',
      answers: 'group-message',
      from: { address: peer.recipient },
      files: [{ type: 'text/plain', size: 6 }],
    },
  ]);
  expect(await people.openFile('late', received.messages[0]!.files[0]!.id)).toEqual(
    Buffer.from('sample'),
  );
  phone.events().clear(group.chat, 'late');
  phone.events().save({
    messages: Array.from({ length: 51 }, (_, i) => ({ ...question, message: 'batch' + i })),
  });
  const newer = await people.readSince(received.mark);
  expect(newer.messages).toHaveLength(50);
  expect((await people.readSince(newer.mark)).messages).toMatchObject([{ id: 'batch50' }]);
  const page = await people.older(['+1 (202) 555-0111'], null);
  expect(page.messages).toHaveLength(50);
  expect((await people.older([peer.recipient], page.next)).messages[0]?.id).toBe('batch0');
  const outgoing = {
    attempt: 'one',
    to: [{ address: '+1 202 555 0111' }],
    conversation: peer.chat,
    text: 'Afternoon.',
    answers: 'first',
  };
  expect(await people.isItThere(outgoing)).toBe('cannot tell');
  const sent = await people.write(outgoing);
  if (sent.state !== 'sent') throw Error(JSON.stringify(sent));
  expect(send.mock.calls.at(-1)).toMatchObject([
    peer.chat,
    outgoing.text,
    peer.recipient,
    { messageId: sent.id, quote: question },
  ]);
  phone.events().save({ messages: [{ ...question, fromMe: true, message: sent.id }] });
  expect(await people.isItThere(outgoing)).toBe('yes');
  expect(
    await people.write({
      ...outgoing,
      attempt: 'group',
      conversation: group.chat,
      to: [{ address: '' }],
      answers: 'group-message',
    }),
  ).toMatchObject({ state: 'sent' });
  expect(send.mock.calls.at(-1)?.[0]).toBe(group.chat);
  expect(
    await people.write({
      ...outgoing,
      attempt: 'mapped',
      conversation: hidden.chat,
      to: [{ address: '+12025550123' }],
      answers: 'hidden',
    }),
  ).toMatchObject({ state: 'sent' });
  expect(send.mock.calls.at(-1)?.[0]).toBe(hidden.chat);
  send.mockResolvedValueOnce('unknown');
  expect(await people.write({ ...outgoing, attempt: 'two' })).toEqual({ state: 'cannot tell' });
  expect(await people.isItThere({ ...outgoing, attempt: 'two' })).toBe('cannot tell');
  expect(await people.write({ ...outgoing, conversation: group.chat })).toMatchObject({
    state: 'refused',
  });
  await call('PATCH', '/accounts/' + account + '/permissions', {
    choices: { write_answer: 'off' },
  });
  expect((await draft(me.chat)).statusCode).toBe(400);
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'changes' });
  const lost = await write('Three.');
  phone.events().lost();
  await answer(lost);
  await operations.cards.settled();
  expect(operations.accounts.show(account).state).toBe('signed_out');
  expect(send).toHaveBeenCalledTimes(10);
  phone.number = '+12025550155';
  const second = await link();
  expect(second).not.toBe(account);
  await call('DELETE', '/accounts/' + second);
  expect(close).toHaveBeenCalledWith(true);
  await call('DELETE', '/accounts/' + account);
  expect(operations.accounts.list()).toHaveLength(0);
  expect(readdirSync(directory + '/history')).toEqual([]);
  await call('PUT', '/dangerous-mode', { enabled: false });
}

function invented_phone() {
  let events!: DeviceEvents;
  const send = vi.fn(
    async (
      _chat: string,
      _text: string,
      _recipient: string,
      _content: { messageId?: string },
    ): Promise<'sent' | 'unknown'> => 'sent',
  );
  const close = vi.fn(async (_unlink: boolean) => true);
  const older = vi.fn(async (_item: Entry) => 'unavailable');
  const open: OpenDevice = async (_saved, sink, store) => {
    events = sink;
    sink.qr('invented');
    const linked = phone.number;
    const history = new History(store.directory, store.id, store.key);
    return {
      lookupPhone: async (lid) => phone.numbers.get(lid),
      account: () => (phone.running ? linked : null),
      check: () => {
        phone.running = true;
      },
      save: () => 'fictional',
      send,
      download: async () => Buffer.from('sample'),
      older,
      search: async (...args) => history.read(...args),
      close: async (unlink) => {
        history.close(false, () => {});
        return close(unlink);
      },
    };
  };
  const phone = {
    running: true,
    numbers: new Map<string, string>(),
    number: '+12025550144',
    events: () => events,
    open,
    send,
    close,
    older,
  };
  return phone;
}

// An existing Messages chat can change service after Review. The card must never authorize the new route.
test('People reads iMessage with its approval and sends with the caller permissions', async () => {
  const mac = await invented_mac();
  cleanups.push(async () => mac.close());
  const { call, operations, ticket_id, runtime } = await home({}, undefined, mac.macs);
  for (const action of ['disk', 'contacts', 'automation'])
    await call('POST', '/imessage/setup', { machine_id: 'mac', action });
  const account = (
    await call('POST', '/keys', {
      service: 'imessage',
      auth_type: 'custom_credential',
      fields: { machine_id: 'mac', sending: 'true' },
    })
  ).json().account_id;
  const permissions = '/accounts/' + account + '/permissions';
  await call('PATCH', permissions, { permission: 'custom', choices: { write_answer: 'allow' } });
  const service = imessage(operations, account, {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: null,
  });
  await expect(service.readSince(null)).rejects.toThrow('not approved');
  expect(operations.accounts.show(account).people_reads).toBe(false);
  expect(
    (await call('PUT', '/accounts/' + account + '/people', { on: true })).json().people_reads,
  ).toBe(true);
  mac.db.exec(`ALTER TABLE message ADD COLUMN is_delivered;
    ALTER TABLE message ADD COLUMN associated_message_type;
    ALTER TABLE message ADD COLUMN item_type;
    ALTER TABLE message ADD COLUMN thread_originator_guid;
    ALTER TABLE message ADD COLUMN destination_caller_id;
    ALTER TABLE attachment ADD COLUMN guid;
    ALTER TABLE attachment ADD COLUMN mime_type;
    ALTER TABLE attachment ADD COLUMN total_bytes;
    UPDATE attachment SET guid='file-'||ROWID, mime_type='application/pdf',total_bytes=6;
    UPDATE message SET thread_originator_guid='original' WHERE ROWID=1;`);
  const start = await service.readSince(null);
  expect(start.messages).toEqual([]);
  const addresses = ['+1 (202) 555-0102'];
  const older = await service.older(addresses, null);
  expect(older.messages).toHaveLength(50);
  const out = { attempt: 'one', text: 'Good morning', to: [{ address: '+12025550101' }] };
  expect(await service.write(out)).toEqual({ state: 'cannot tell' });
  expect(await service.write(out)).toEqual({ state: 'cannot tell' });
  expect(await service.isItThere(out)).toBe('cannot tell');
  mac.db
    .exec(`INSERT INTO message(guid,text,is_from_me,date,is_delivered) VALUES ('late','Good morning',1,1000000000,1);
    INSERT INTO chat_message_join VALUES (1,54,1000000000);`);
  expect(await service.isItThere(out)).toBe('yes');
  const updates = await service.readSince(start.mark);
  expect(updates.messages).toMatchObject([
    { id: 'late', direction: 'out', at: 978307201000, conversation: 'any;-;1', to: out.to },
  ]);
  expect((await service.readSince(updates.mark)).messages).toEqual([]);
  const end = await service.older(addresses, older.next);
  expect(end.next).toBeNull();
  expect(end.messages).toHaveLength(3);
  expect(end.messages.at(-1)).toMatchObject({
    account,
    service: 'imessage',
    id: '1',
    group: 'School',
    answers: 'original',
    from: { address: '+12025550101', name: 'Alex' },
    text: mac.token,
    files: [{ id: 'file-1' }, { id: 'file-2', name: '2.pdf', type: 'application/pdf', size: 6 }],
  });
  expect(await service.openFile('1', 'file-2')).toEqual(Buffer.from('second'));
  await expect(service.openFile('2', 'file-2')).rejects.toThrow('unavailable');
  const ask = mac.macs.ask.bind(mac.macs);
  const delivery = vi.spyOn(runtime.macs!, 'ask').mockImplementation(async (id, request, bytes) => {
    const response = await ask(id, request, bytes);
    if (request.action === 'send')
      mac.db
        .exec(`INSERT INTO message(guid,text,is_from_me,date,is_delivered) VALUES ('receipt','Good morning',1,2000000000,1);
      INSERT INTO chat_message_join VALUES (1,55,2000000000);`);
    return response;
  });
  expect(await service.write({ ...out, attempt: 'delivered' })).toEqual({
    state: 'sent',
    id: 'receipt',
  });
  delivery.mockRestore();
  expect(mac.sent).toEqual(['iMessage', 'iMessage']);
  mac.sleep();
  await expect(service.readSince(updates.mark)).rejects.toThrow('away');
  mac.wake();
  await call('PATCH', permissions, { choices: { write_answer: 'off' } });
  const blocked = { ...out, attempt: 'blocked' };
  expect(await service.write(blocked)).toMatchObject({ state: 'refused' });
  expect(await service.isItThere(blocked)).toBe('no');
  await call('PATCH', permissions, { permission: 'changes' });
  expect(await service.write({ ...out, attempt: 'ask' })).toMatchObject({
    state: 'refused',
    reason: expect.stringContaining('needs an approval'),
  });
  mac.db.exec(`UPDATE handle SET id='0044 (0)20 7946-0018' WHERE ROWID=2;
    UPDATE handle SET id='2025550101' WHERE ROWID=1;
    INSERT INTO handle VALUES ('+12025550103 ext. 4'),('urn:example:2'),('123@s.whatsapp.net'),('123@lid'),('Test@Example.org'),('911');
    INSERT INTO chat_handle_join VALUES (2,3),(2,4),(2,5),(2,6),(2,7),(2,8);`);
  const mixed = await service.older(['+442079460018'], null);
  expect(mixed.messages[0]).toMatchObject({
    from: { address: '2025550101' },
    to: [
      { address: 'mac@example.test' },
      { address: '+12025550103 ext. 4' },
      { address: '+442079460018' },
      { address: '', name: 'Sam' },
      { address: '' },
      { address: '911' },
      { address: 'test@example.org' },
      { address: '' },
    ],
  });
  expect((await service.older(['2025550101', '123@s.whatsapp.net'], null)).messages).toEqual([]);
  const position = await service.readSince(null);
  const add = (id: string, text: string | null, reaction = 0, item = 0) => {
    const { lastInsertRowid: row } = mac.db
      .prepare(
        `INSERT INTO message
      (guid,text,date,is_from_me,handle_id,associated_message_type,item_type)
      VALUES (?,?,700000000000000000,0,1,?,?)`,
      )
      .run(id, text, reaction, item);
    mac.db.prepare('INSERT INTO chat_message_join VALUES (2,?,700000000000000000)').run(row);
    return row;
  };
  for (let i = 0; i < 50; i++) add('heart-' + i, 'Loved a message', 2000);
  add('removed', 'Removed a heart', 3000);
  add('joined', null, 0, 1);
  add('renamed', 'New name', 0, 2);
  const lastEvent = add('left', null, 0, 3);
  const skipped = await service.readSince(position.mark);
  expect(skipped).toEqual({ messages: [], mark: String(lastEvent) });
  const sticker = add('sticker', null, 1000);
  const file = add('file', null);
  mac.db.prepare('INSERT INTO message_attachment_join VALUES (?,1),(?,2)').run(sticker, file);
  add('words', 'Loved a message');
  const visible = await service.readSince(skipped.mark);
  expect(visible.messages).toMatchObject([
    { id: 'sticker', text: '', files: [{ id: 'file-1' }] },
    { id: 'file', text: '', files: [{ id: 'file-2' }] },
    { id: 'words', text: 'Loved a message' },
  ]);
  const history = await service.older(['+442079460018'], null);
  expect(history.messages).toHaveLength(50);
  expect(history.messages.slice(0, 4).map((m) => m.id)).toEqual(['words', 'file', 'sticker', '53']);
  const agentChat = await mac.macs.ask('mac', { action: 'read_chat', chat: 'any;+;2' });
  expect(agentChat.body.result?.messages).toContainEqual(
    expect.objectContaining({ message: 'removed' }),
  );
});

async function check_imessage(
  { call, agent, card, operations }: Awaited<ReturnType<typeof home>>,
  mac: Awaited<ReturnType<typeof invented_mac>>,
) {
  const fields = {
    service: 'imessage',
    auth_type: 'custom_credential',
    fields: { machine_id: 'mac', sending: 'true' },
  };
  const read_only = { ...fields, fields: { machine_id: 'mac' } };
  expect((await agent('/keys', fields)).statusCode).toBeGreaterThanOrEqual(400);
  const permit = async (action: string) =>
    (await call('POST', '/imessage/setup', { machine_id: 'mac', action })).json().access;
  expect(
    (await agent('/imessage/setup', { machine_id: 'mac', action: 'automation' })).statusCode,
  ).toBeGreaterThanOrEqual(400);
  expect((await call('POST', '/keys', fields)).statusCode).toBeGreaterThanOrEqual(400);
  expect(await permit('automation')).toEqual({ automation: true, disk: false, contacts: false });
  const linked = (await call('POST', '/keys', fields)).json();
  let account = linked.account_id;
  expect(account, linked.error?.message).toBeTruthy();
  const stopped = async () =>
    (await call('GET', ''))
      .json()
      .accounts.find((row: { account_id: string }) => row.account_id === account).mac
      .reading_stopped;
  // Nothing stops for a person who allowed only sending.
  expect(await stopped()).toBeUndefined();
  const run = async (tool: string, input: object) =>
    (await agent('/run', { account, tool, input })).json();
  const chat = 'any;+;2';
  const write = () => run('write_answer', { chat, text: crypto.randomUUID() });
  const allow = async (id: string) => {
    await call('POST', '/cards/' + id + '/answer', { answer: 'once' });
    await operations.cards.settled();
  };
  const directText = (address: string) =>
    run('write_answer', { chat: address, text: crypto.randomUUID() });
  const number = '+12025550199';
  const email = 'new@example.test';
  const firstContact = await directText(number);
  const review = await card(firstContact.card_id);
  expect(JSON.parse(review.card.input)).toMatchObject({ to: number, route: 'iMessage' });
  expect(card_words(review).line).toContain('Goes out as iMessage');
  mac.switchAccount('different@example.test');
  await allow(firstContact.card_id);
  expect(mac.sent).toEqual([]);
  mac.switchAccount('mac@example.test');
  expect((await directText('Alex')).error).toBeTruthy();
  expect((await directText(number + ', ' + email)).error).toBeTruthy();
  const fresh = await directText(email);
  expect(JSON.parse((await card(fresh.card_id)).card.input).to).toBe(email);
  await allow(fresh.card_id);
  await allow(fresh.card_id);
  expect(mac.sent.splice(0)).toEqual(['iMessage']);
  expect((await run('list_chats', {})).state).toBe('failed');
  expect(await permit('disk')).toEqual({ automation: true, disk: true, contacts: false });
  mac.access.disk = false;
  await permit('status');
  expect(await stopped()).toBe(true);
  await permit('disk');
  expect(await stopped()).toBeUndefined();
  mac.access.automation = false;
  expect((await run('list_chats', {})).result.chats).toContainEqual(
    expect.objectContaining({ name: '+12025550101' }),
  );
  expect((await directText(email)).error).toBeTruthy();
  expect(await permit('contacts')).toEqual({ automation: false, disk: true, contacts: true });
  await permit('automation');
  const chats = await run('list_chats', { query: 'alex' });
  expect(chats.result.chats).toMatchObject([
    { group: true, name: 'School', unread: 1 },
    { name: 'Alex' },
  ]);
  const first = (await run('read_chat', { chat })).result;
  expect(first.next).toBe(50);
  const next = (await run('read_chat', { chat, offset: first.next })).result;
  expect(next.messages.at(-1)).toMatchObject({
    message: '1',
    sender: 'Alex',
    attachments: [{ part: 1 }, { part: 2 }],
  });
  expect((await run('search_messages', { query: mac.token })).result.messages).toMatchObject([
    { chat, message: '1' },
  ]);
  const media = await run('open_media', { chat, message: '1', part: 2 });
  expect(media.result.name).toBe('2.pdf');
  expect((await run('open_media', { chat: 'any;-;1', message: '1' })).state).toBe('failed');
  expect((await run('write_answer', { chat, message: '1' })).error.message).toMatch(/context/);
  expect((await run('write_answer', { chat: 'any;-;3', text: mac.token })).error.message).toMatch(
    /unknown/,
  );
  const firstAsk = await write();
  const saved = await card(firstAsk.card_id);
  expect(card_words(saved).line).toContain('Goes out as SMS');
  expect(JSON.parse(saved.card.input).name).toBe('School');
  mac.db.exec("UPDATE chat SET service_name='RCS' WHERE ROWID=2");
  await allow(firstAsk.card_id);
  expect(mac.sent).toEqual([]);
  const changed = await write();
  mac.db.exec("UPDATE handle SET id='+12025550103' WHERE ROWID=1");
  await allow(changed.card_id);
  expect(mac.sent).toEqual([]);
  mac.db.exec("UPDATE handle SET id='+12025550101' WHERE ROWID=1");
  const rcs = await write();
  await allow(rcs.card_id);
  await allow(rcs.card_id);
  expect((await card(rcs.card_id)).card.outcome).toBe('unknown');
  const fileId = media.result.file.split('/').pop();
  const direct = { chat: 'any;-;1', fileId };
  const picture = (await run('write_answer', direct)).card_id;
  await allow(picture);
  await allow(picture);
  const message = 'Messages took the file. Delivery is not confirmed.';
  expect(card_words(await card(picture)).settled).toBe(message);
  const response = (await call('GET', '/cards/' + picture + '/result')).json();
  expect(response.result).toEqual({ accepted: true, message });
  expect(mac.sent).toEqual(['RCS', 'iMessage']);
  await call('PUT', '/dangerous-mode', { enabled: true });
  await run('write_answer', { chat: direct.chat, text: mac.token });
  expect(mac.sent).toEqual(['RCS', 'iMessage', 'iMessage']);
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'custom' });
  await call('PATCH', '/accounts/' + account + '/permissions', {
    choices: { write_answer: 'off' },
  });
  await write();
  expect(mac.sent).toHaveLength(3);
  await call('PUT', '/dangerous-mode', { enabled: false });
  await call('PATCH', '/accounts/' + account + '/permissions', { permission: 'changes' });
  mac.expireNext();
  const expired = await run('write_answer', { chat: direct.chat, text: mac.token });
  await allow(expired.card_id);
  expect((await card(expired.card_id)).card.failure).toContain('expired');
  expect(mac.sent).toHaveLength(3);
  await call('DELETE', '/accounts/' + account);
  mac.access.automation = mac.access.contacts = false;
  // macOS can still allow the sending from an earlier time. Only the press of the person counts.
  mac.access.automation = true;
  const reading = (await call('POST', '/keys', read_only)).json();
  account = reading.account_id;
  expect(reading.mac).toEqual({
    ...{ machine_id: 'mac', name: 'Mac', is_away: false, sending: false },
    access: { disk: true, contacts: false },
  });
  const chosen = { permission: 'custom', choices: { search_messages: 'allow' } };
  const custom = await call('PATCH', '/accounts/' + account + '/permissions', chosen);
  expect(custom.statusCode, custom.body).toBe(200);
  const machines = async () => (await call('GET', '/imessage/macs?account_id=' + account)).json();
  expect(await machines()).toMatchObject([{ machine_id: 'mac', sending: false }]);
  expect((await run('read_chat', { chat })).result.next).toBe(50);
  await permit('automation');
  // One Mac is one account, from each page, and what the person chose for it stays.
  const upgraded = (await call('POST', '/keys', fields)).json();
  expect(upgraded.account_id, upgraded.error?.message).toBe(account);
  expect(upgraded.permission).toBe('custom');
  const again = (await call('POST', '/keys', read_only)).json();
  expect(again).toMatchObject({ account_id: account, mac: { sending: true } });
  expect(await machines()).toMatchObject([{ machine_id: 'mac', sending: true }]);
  mac.sleep();
  expect((await run('read_chat', { chat })).message).toContain('away');
  await call('DELETE', '/accounts/' + account);
}

test('only the User grants People access and revocation cancels the current Gmail read', async () => {
  const { call, app, operations, connector, f, headers, connect } = await home();
  const other = (await connect()).json();
  expect(other.people_reads).toBeUndefined();
  expect(
    (await call('PUT', '/accounts/' + other.account_id + '/people', { on: true })).statusCode,
  ).toBe(400);
  connector.person = 'mira@example.com';
  const mail = (await call('POST', '/sign-ins', { service: 'gmail' })).json();
  const { account_id } = (await call('GET', '/sign-ins/' + mail.attempt_id)).json();
  const path = '/accounts/' + account_id;
  const change = (on: boolean) => call('PUT', path + '/people', { on });
  const read = () =>
    operations.run(
      { built_in: 'people', name: 'People' },
      {
        account: account_id,
        tool: null,
        input: { method: 'GET', endpoint: '/users/me/profile' },
      },
    );
  const account = () => operations.accounts.show(account_id);
  expect(account().people_reads).toBe(false);
  await expect(read()).rejects.toThrow('not approved');
  for (const on of [true, false]) {
    if (!on) expect((await change(true)).json()).toMatchObject({ people_reads: true, scripts: [] });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/connections' + path + '/people',
      headers,
      payload: { on },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(account().people_reads).toBe(!on);
  }
  const id = f.database.read(
    (sql) =>
      sql.get<{ approval_id: string }>(
        "SELECT approval_id FROM command_approvals WHERE account_id=? AND owner_id='people'",
        [account_id],
      )!.approval_id,
  );
  expect((await call('DELETE', path + '/scripts/' + id)).statusCode).toBeGreaterThanOrEqual(400);
  expect((await read()).state).toBe('done');
  f.database.write((tx) => tx.run('CREATE TABLE example_notes (source TEXT, note TEXT)'));
  operations.accounts.people.on_account_gone((tx, id) => {
    tx.run('DELETE FROM example_notes WHERE source=?', [id]);
  });
  const notes = () =>
    f.database.read((sql) =>
      sql
        .all<{ note: string }>('SELECT note FROM example_notes ORDER BY note')
        .map((row) => row.note),
    );
  f.database.write((tx) =>
    tx.run("INSERT INTO example_notes VALUES(NULL,'written'),('elsewhere','other')"),
  );
  const original = connector.call.bind(connector);
  for (const disconnect of [false, true]) {
    f.database.write((tx) =>
      tx.run("INSERT INTO example_notes VALUES(?,'imported')", [account_id]),
    );
    if (disconnect) {
      connector.accepts = false;
      await read();
      expect(account()).toMatchObject({ state: 'signed_out', people_reads: true });
      expect(notes()).toEqual(['imported', 'other', 'written']);
      connector.accepts = true;
      const again = (await call('POST', '/sign-ins', { service: 'gmail' })).json();
      await call('GET', '/sign-ins/' + again.attempt_id);
      expect(account()).toMatchObject({ state: 'active', people_reads: true });
    }
    const started = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const spy = vi
      .spyOn(connector, 'call')
      .mockImplementation(async (...args: Parameters<Connector['call']>) => {
        const answer = await original(args[0], args[1]);
        if (args[1].path === '/v1/proxy/gmail') {
          started.resolve(args[2]!);
          await finish.promise;
        }
        return answer;
      });
    const canceled = expect(read()).rejects.toMatchObject({ name: 'AbortError' });
    const signal = await started.promise;
    if (disconnect) await operations.accounts.disconnect(account_id);
    else await change(false);
    expect(signal.aborted).toBe(true);
    await canceled;
    expect(notes()).toEqual(['other', 'written']);
    if (!disconnect) {
      await expect(read()).rejects.toThrow('not approved');
      await change(true);
    }
    finish.resolve();
    spy.mockRestore();
  }
});

test('People respects the sender on a new WhatsApp account', async () => {
  const phone = invented_phone();
  const { call, f, operations, ticket_id } = await home({}, phone.open);
  const start = await call('POST', '/sign-ins', { service: 'whatsapp_personal' });
  const account = (await call('GET', '/sign-ins/' + start.json().attempt_id)).json().account_id;
  const chat = '12025550111@s.whatsapp.net';
  const recipient = '+12025550111';
  phone.events().save({ contacts: [{ chat, recipient }] });
  expect(operations.accounts.show(account).people_reads).toBe(false);
  expect(
    (await call('PUT', '/accounts/' + account + '/people', { on: true })).json().people_reads,
  ).toBe(true);
  const user = whatsapp(operations, account, {
    principal: { kind: 'owner', id: 'owner' },
    conversationId: null,
  });
  const agent = whatsapp(operations, account, {
    principal: { kind: 'ticket', id: ticket_id },
    conversationId: 'connections-conversation',
  });
  const message = { attempt: 'agent', to: [{ address: recipient }], text: 'Tomorrow?' };
  const first = await agent.readSince(null);
  const event = { chat, fromMe: false, at: 1, original: '' };
  phone.events().save({
    messages: [
      {
        ...event,
        message: 'reaction',
        raw: Buffer.from(
          proto.WebMessageInfo.encode({ message: { reactionMessage: { text: '❤️' } } }).finish(),
        ).toString('base64'),
      },
      {
        ...event,
        message: 'notice',
        raw: Buffer.from(
          proto.WebMessageInfo.encode({
            messageStubType: proto.WebMessageInfo.StubType.GROUP_PARTICIPANT_ADD,
          }).finish(),
        ).toString('base64'),
      },
    ],
  });
  const skipped = await agent.readSince(first.mark);
  expect(skipped.messages).toEqual([]);
  expect(skipped.mark).not.toBe(first.mark);
  expect((await agent.older([recipient], null)).messages).toEqual([]);

  const direct = await user.write({ ...message, attempt: 'user' });
  const pending = await agent.write(message);
  const card = f.database.read((sql) =>
    sql.get<{ card_id: string }>('SELECT card_id FROM connection_cards WHERE account_id=?', [
      account,
    ]),
  )!;
  const before = await agent.isItThere(message);
  expect(direct).toMatchObject({
    state: 'refused',
    reason: expect.stringContaining('only an agent'),
  });
  expect(pending.state).toBe('cannot tell');
  expect(before).toBe('cannot tell');
  expect(phone.send).not.toHaveBeenCalled();
  await call('POST', '/cards/' + card.card_id + '/answer', { answer: 'once' });
  await operations.cards.settled();
  const send = phone.send.mock.calls.at(-1)!;
  phone.events().save({
    messages: [{ chat, message: send[3].messageId!, original: message.text, fromMe: true, at: 1 }],
  });
  expect(await agent.isItThere(message)).toBe('yes');
  expect(phone.send).toHaveBeenCalledTimes(1);
});
