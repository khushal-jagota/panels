/** A machine without its home: the real connector on a copy, with an invented network. */
import dns from 'node:dns/promises';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectorRuntime, type ConnectorRuntime } from '@oomol-lab/open-connector';
import { expect, vi } from 'vitest';
import { service_catalog } from '../catalog/index.ts';
import type { Connector, ConnectorSettings } from '../connector/process.ts';
import type { CopiedAccount, DoneAlone, Replica } from '../replica/contracts.ts';
import { answer_from_copy, MachineDoor } from '../replica/door.ts';
import type { HomeFault } from '../replica/door.ts';
import { connector_version } from '../replica/home.ts';
import { MachineConnections, WAITS_FOR_HOME } from '../replica/machine.ts';
import type { MachineConnectionsOptions } from '../replica/machine.ts';
import { on_a_machine } from './machine_program.ts';
import { COPY_LIVES_MILLISECONDS } from '../replica/saved.ts';
import { login_for_machine } from '../replica/what_travels.ts';

const ADMIN = 'a'.repeat(40);
const HOUR = 60 * 60_000;
const SECRETS = ['refresh-key', 'setup-secret', 'signing-secret'];
const login = (ends_in: number) => ({
  authType: 'oauth2',
  accessToken: 'access',
  tokenType: 'Bearer',
  refreshToken: 'refresh-key',
  expiresAt: new Date(Date.now() + ends_in).toISOString(),
  profile: { accountId: 'a', displayName: 'A', grantedScopes: [] },
  metadata: {
    oauthClientId: 'setup-id',
    oauthClientConfig: { clientId: 'setup-id', clientSecret: 'setup-secret' },
    expires_in: 3600,
  },
});

/** Risk: a refresh key or a setup secret of another service than Google leaves the home. */
export function check_what_travels(): void {
  const travels = service_catalog()
    .services.filter(({ service }) => {
      const copy = login_for_machine(service, JSON.stringify(login(HOUR)))!;
      return SECRETS.some((secret) => copy.includes(secret));
    })
    .map(({ service }) => service);
  const google = service_catalog().services.filter(({ ways }) => ways.includes('google'));
  expect(travels.sort()).toEqual(google.map(({ service }) => service).sort());
  // It signs each call with the setup, so without the secret the login is of no use.
  const signs = { ...login(HOUR), providerSecret: { appSecret: 'signing-secret' } };
  expect(login_for_machine('etsy', JSON.stringify(signs))).toBeNull();
  const extra = { ...login(HOUR), metadata: { oauthClientSecretExtra: { appSecret: 'signs' } } };
  expect(login_for_machine('bilibili', JSON.stringify(extra))).toBeNull();
  // Tencent Docs sends the ID of the setup with each call, and an ID is no secret.
  const names_setup = { ...login(HOUR), metadata: { ...login(HOUR).metadata, clientId: 'its-id' } };
  expect(login_for_machine('tencent_docs', JSON.stringify(names_setup))).toContain('its-id');
}

function in_this_process(settings: () => ConnectorSettings): Connector & { starts: number } {
  let runtime: ConnectorRuntime | null = null;
  const running = new Set<Promise<unknown>>();
  const stop = async () => {
    await runtime?.close();
    runtime = null;
  };
  return {
    starts: 0,
    async call(_origin, { method, path, headers, body }) {
      if (!runtime) {
        const { directory, encryption_key, fill } = settings();
        this.starts += 1;
        runtime = await createConnectorRuntime({
          dataDir: directory,
          publicOrigin: 'http://localhost',
          adminToken: ADMIN,
          runtimeToken: ADMIN,
          encryptionKey: encryption_key,
        });
        fill!();
      }
      const call = Promise.resolve(
        runtime.fetch(
          new Request('http://localhost' + path, {
            method,
            headers: { ...headers, authorization: `Bearer ${ADMIN}` },
            body,
          }),
        ),
      );
      running.add(call);
      const answer = await call.finally(() => running.delete(call));
      return { status: answer.status, body: await answer.text(), refusal: null, unanswered: false };
    },
    // As the real one: it ends after every running call.
    rest: async () => {
      await Promise.allSettled(running);
      await stop();
    },
    stop,
  };
}
/** Risk: a change happens twice, or the home never hears what an agent did without it. */
async function check_door(
  options: MachineConnectionsOptions,
  replica: Replica,
  sent: string[],
): Promise<void> {
  let near = false;
  let next = replica;
  const logged: DoneAlone[] = [];
  const later: string[] = [];
  const door = new MachineDoor({
    ...options,
    home: {
      near: async () => near,
      fault: (error) => error as HomeFault,
      fetch_copy: async () => next,
      log_done: async (done) => void logged.push(...done),
    },
  });
  const arrived = new Set<string>();
  const agent = {
    conversation_id: 'agent',
    turn: 1,
    write_later: async (_path: string, _body: object, id: string) =>
      !arrived.has(id) && later.push(id) > 0,
  };
  const never = async () => Promise.reject(new Error('The home is away.'));
  const read = { account: 'gmail', tool: 'list_labels', input: {} };
  const change = { account: 'airtable', tool: null, input: { method: 'GET', endpoint: '/v0/me' } };
  try {
    // Risk: one search while the home is away stops the machine program and all its agents.
    await on_a_machine({ connections: door, client: { read: never } }, async (command) => {
      for (const _try of [1, 2])
        expect(await command('service', 'search', 'send email')).toMatchObject({
          exit_code: 0,
          stdout: expect.stringContaining('[gmail] · Connected as gmail\n'),
        });
    });
    expect(await door.run(agent, read, never)).toMatchObject({ state: 'done' });
    near = true;
    sent.length = 0;
    // The home can have done the change before the link broke, and a read does no harm twice.
    const breaks = () => Promise.reject('no_answer');
    await expect(door.run(agent, change, breaks)).rejects.toBe('no_answer');
    expect(sent).toEqual([]);
    expect(await door.run(agent, read, breaks)).toMatchObject({ state: 'done' });
    expect(await door.run(agent, change, () => Promise.reject('not_taken'))).toMatchObject({
      state: 'done',
    });
    // A stop in the middle of a write leaves half a line.
    appendFileSync(options.folder + '-done.jsonl', '{"at":');
    door.leased('another');
    await vi.waitFor(() =>
      expect(logged.map(({ tool }) => tool)).toEqual(['list_labels', 'list_labels', null]),
    );
    // The new copy has no Dangerous mode, so this waits. The second try asks for no second message.
    near = false;
    for (const _try of [1, 2])
      expect(await door.run(agent, change, never)).toMatchObject({ code: WAITS_FOR_HOME });
    expect(new Set(later).size).toBe(1);
    // Risk: the home comes back for some seconds, and the next wait asks for no message.
    arrived.add(later[0]!);
    expect(await door.run(agent, change, never)).toMatchObject({ code: WAITS_FOR_HOME });
    expect(new Set(later).size).toBe(2);
    // Risk: an agent that must wait is not told what to do, and nobody wakes it.
    near = true;
    const no_login = { account: 'linear', tool: 'get_all_linear_teams', input: {} };
    expect(await door.run(agent, no_login, breaks)).toMatchObject({
      code: WAITS_FOR_HOME,
      message: expect.stringContaining('You get a message when the home is back.'),
    });
    expect(new Set(later).size).toBe(3);

    // Risk: the copy is replaced during a send, and the agent sends it a second time.
    near = false;
    const gmail = replica.accounts.find(({ service }) => service === 'gmail')!;
    const others = replica.accounts.filter((account) => account !== gmail);
    const same_name = { ...gmail, account_id: 'gmail_other' };
    const invented = globalThis.fetch;
    for (const accounts of [others, [...others, same_name]]) {
      next = replica;
      // A lease does nothing while the one before it still works, so ask until the copy is there.
      await vi.waitFor(() => {
        door.leased('first');
        expect(door.copied('gmail').accounts).toEqual([gmail]);
      });
      logged.length = 0;
      globalThis.fetch = async (input, init) => {
        // Not the renewal of the login, which goes out before the send.
        if (!new Request(input, init).url.includes('gmail.googleapis.com'))
          return await invented(input, init);
        globalThis.fetch = invented;
        next = { ...replica, accounts };
        door.leased('next');
        await vi.waitFor(() =>
          expect(door.copied('gmail').accounts).toEqual(accounts.filter((a) => a === same_name)),
        );
        return await invented(input, init);
      };
      expect(await door.run(agent, read, never)).toMatchObject({ state: 'done' });
      await vi.waitFor(() => {
        door.leased('next');
        expect(logged).toMatchObject([{ account_id: 'gmail', tool: 'list_labels' }]);
      });
    }
  } finally {
    await door.stop();
  }
}
/** Risk: a machine sends what the User must allow, or cannot use the logins that it has. */
export async function check_machine_without_home(): Promise<void> {
  const real_lookup = dns.lookup;
  const real_fetch = globalThis.fetch;
  const folder = join(mkdtempSync(join(tmpdir(), 'copy-')), 'connections');
  let now = Date.now();
  let connector!: ReturnType<typeof in_this_process>;
  const options = {
    folder,
    child_processes: null as never,
    programs: {},
    now: () => now,
    start: (settings: () => ConnectorSettings) => (connector = in_this_process(settings)),
  };
  const machine = () => new MachineConnections(options);
  const sent: string[] = [];
  dns.lookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;
  syncBuiltinESMExports();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push(`${new URL(request.url).host} ${request.headers.get('authorization')}`);
    if (request.url.includes('oauth2.googleapis.com'))
      return Response.json({ access_token: 'renewed', expires_in: 3600 });
    if (!request.url.includes('mcp.invented')) return Response.json({ id: 'me', labels: [] });
    const { id, method } = (await request.json()) as { id?: number; method: string };
    if (id === undefined) return new Response(null, { status: 202 });
    const result =
      method === 'initialize'
        ? {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'invented', version: '1' },
          }
        : { content: [{ type: 'text', text: 'a note' }] };
    return Response.json({ jsonrpc: '2.0', id, result });
  }) as typeof fetch;
  const account = (service: string, ends_in: number, also: object = {}): CopiedAccount => ({
    account_id: service,
    name: null,
    auth_type: 'oauth2',
    updated_at: 1,
    service,
    service_name: service,
    connector_service: service,
    mcp_address: null,
    state: 'active',
    permissions: { permission: 'changes', custom_base: null, choices: {} },
    scripts: [],
    program_login: null,
    login: {
      id: `login-${service}`,
      service,
      connection_name: 'default',
      value: login_for_machine(service, JSON.stringify({ ...login(ends_in), ...also }))!,
    },
    ...also,
  });
  const none = { permission: 'none', custom_base: null, choices: {} } as const;
  const replica: Replica = {
    connector_version: connector_version(),
    dangerous_mode: false,
    programs: {},
    accounts: [
      account('airtable', HOUR),
      account('linear', -HOUR, { permissions: none }),
      account('gmail', -HOUR),
      account('mcp_invented', HOUR, {
        mcp_address: 'https://mcp.invented.example/mcp',
        permissions: none,
      }),
    ],
    mcp_services: [
      {
        service: 'mcp_invented',
        name_key: 'invented',
        display_name: 'invented',
        endpoint: 'https://mcp.invented.example/mcp',
        transport: 'streamable_http',
        auth_json: JSON.stringify({
          type: 'oauth2',
          definition: {
            type: 'oauth2',
            authorizationUrl: 'https://mcp.invented.example/authorize',
            tokenUrl: 'https://mcp.invented.example/token',
            scopes: [],
          },
        }),
        enabled: 1,
        actions_json: JSON.stringify([
          {
            id: 'mcp_invented.list_notes',
            service: 'mcp_invented',
            name: 'list_notes',
            description: 'Lists notes',
            operationType: 'read',
            requiredScopes: [],
            providerPermissions: [],
            inputSchema: { type: 'object' },
            outputSchema: {},
          },
        ]),
        revision: '1',
      },
    ],
  };
  const waits = { answer: { state: 'failed', code: WAITS_FOR_HOME } };
  const direct = (service: string) => ({
    account: service,
    tool: null,
    input: { method: 'GET', endpoint: '/v0/meta/whoami' },
  });
  try {
    await machine().keep(replica);
    // A restart of the machine code while the home is away.
    const works = machine();
    const files = readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8'));
    expect(files.some((text) => text.includes('access'))).toBe(false);

    const read = await works.run({ account: 'gmail', tool: 'list_labels', input: {} });
    expect(read).toMatchObject({ answer: { state: 'done' } });
    expect(sent.at(-1)).toContain('Bearer renewed');
    sent.length = 0;
    expect(
      await works.run({ account: 'gmail', tool: 'create_label', input: { name: 'x' } }),
    ).toMatchObject(waits);
    expect(await works.run(direct('airtable'))).toMatchObject(waits);
    expect(await works.run(direct('linear'))).toMatchObject(waits);
    expect(sent).toEqual([]);
    const notes = await works.run({ account: 'mcp_invented', tool: 'list_notes', input: {} });
    expect(JSON.stringify(notes)).toContain('a note');
    expect(sent.at(-1)).toBe('mcp.invented.example Bearer access');
    sent.length = 0;
    const search = answer_from_copy('/api/connections/search?query=send+email', {})!;
    expect(await search(works)).toMatchObject({
      services: [{ service: 'gmail', accounts: [{ account_id: 'gmail' }] }, {}, {}, {}, {}],
    });
    expect(sent).toEqual([]);
    const { tools } = await works.tools('gmail');
    expect(tools.find(({ tool }) => tool === 'create_label')!.choice).toBe('ask');

    await works.keep({ ...replica, dangerous_mode: true });
    expect(await works.run(direct('airtable'))).toMatchObject({ answer: { state: 'done' } });
    expect(await works.run(direct('airtable'), true)).toBeNull();
    expect(sent).toEqual(['api.airtable.com Bearer access']);
    // A new choice is not in the store, so the connector goes on.
    expect(connector.starts).toBe(1);

    await works.stop();
    await check_door(options, replica, sent);
    await works.keep({ ...replica, connector_version: 'other' });
    expect(await works.run(direct('mcp_invented'))).toMatchObject(waits);
    await expect(works.tools('gmail')).rejects.toThrow('different versions');
    now += COPY_LIVES_MILLISECONDS + HOUR;
    // The machine starts again, and no agent asks for anything.
    const later = machine();
    expect(existsSync(folder)).toBe(false);
    await later.stop();
  } finally {
    await connector?.stop();
    dns.lookup = real_lookup;
    globalThis.fetch = real_fetch;
    syncBuiltinESMExports();
    rmSync(join(folder, '..'), { recursive: true, force: true });
  }
}
