/** A machine without its home: the real connector on a copy, with an invented network. */
import dns from 'node:dns/promises';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectorRuntime, type ConnectorRuntime } from '@oomol-lab/open-connector';
import { expect } from 'vitest';
import { service_catalog } from '../catalog/index.ts';
import type { Connector, ConnectorSettings } from '../connector/process.ts';
import type { CopiedAccount, Replica } from '../replica/contracts.ts';
import { connector_version } from '../replica/home.ts';
import { MachineConnections, WAITS_FOR_HOME } from '../replica/machine.ts';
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
}

function in_this_process(settings: () => ConnectorSettings): Connector & { starts: number } {
  let runtime: ConnectorRuntime | null = null;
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
      const answer = await runtime.fetch(
        new Request('http://localhost' + path, {
          method,
          headers: { ...headers, authorization: `Bearer ${ADMIN}` },
          body,
        }),
      );
      return { status: answer.status, body: await answer.text(), refusal: null, unanswered: false };
    },
    rest: stop,
    stop,
  };
}
/** Risk: a machine sends what the User must allow, or cannot use the logins that it has. */
export async function check_machine_without_home(): Promise<void> {
  const real_lookup = dns.lookup;
  const real_fetch = globalThis.fetch;
  const folder = join(mkdtempSync(join(tmpdir(), 'copy-')), 'connections');
  let now = Date.now();
  let connector!: ReturnType<typeof in_this_process>;
  const machine = () =>
    new MachineConnections({
      folder,
      child_processes: null as never,
      now: () => now,
      start: (settings) => (connector = in_this_process(settings)),
    });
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
    is_mcp: false,
    state: 'active',
    permissions: { permission: 'changes', custom_base: null, choices: {} },
    scripts: [],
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
    accounts: [
      account('airtable', HOUR),
      account('linear', -HOUR, { permissions: none }),
      account('gmail', -HOUR),
      account('mcp_invented', HOUR, { is_mcp: true, permissions: none }),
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
  const waits = { state: 'failed', code: WAITS_FOR_HOME };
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
    expect(read).toMatchObject({ state: 'done' });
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
    const { tools } = await works.tools('gmail');
    expect(tools.find(({ tool }) => tool === 'create_label')!.choice).toBe('ask');

    await works.keep({ ...replica, dangerous_mode: true });
    expect(await works.run(direct('airtable'))).toMatchObject({ state: 'done' });
    expect(await works.run(direct('airtable'), true)).toBeNull();
    expect(sent).toEqual(['api.airtable.com Bearer access']);
    expect(connector.starts).toBe(2);

    await works.keep({ ...replica, connector_version: 'other' });
    expect(await works.run(direct('mcp_invented'))).toMatchObject(waits);
    now += COPY_LIVES_MILLISECONDS;
    expect(works.hash()).toBeNull();
    expect(existsSync(folder)).toBe(false);
  } finally {
    await connector?.stop();
    dns.lookup = real_lookup;
    globalThis.fetch = real_fetch;
    syncBuiltinESMExports();
    rmSync(join(folder, '..'), { recursive: true, force: true });
  }
}
