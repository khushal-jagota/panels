/**
 * From the file on a computer to the account at home, with the real reader, routes and connector.
 * Only the network and the link between the machines are invented.
 */
import type { SpawnOptions } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { createApp } from '../../app.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { create_connections } from '../compose.ts';
import { ConnectorProcess } from '../connector/process.ts';
import { ConnectionCopyInbox } from '../copy_inbox.ts';
import type {
  ConnectionCopySecretPayload,
  FoundConnectionItem,
  FoundConnectionsResponse,
  FoundConnectionView,
  OldCopyView,
} from '../found_contracts.ts';
import { FoundMarks } from '../found_marks.ts';
import { found_connection_routes } from '../found_routes.ts';
import { switched_off } from '../old_copies.ts';
import { createConnectionRoutes } from '../routes.ts';
import { connection_paths } from '../vault.ts';

type Runtime = Parameters<typeof create_connections>[0];
interface Computer {
  readonly account_home: string;
  readonly environment: Record<string, string>;
}
type OpenReader = (computer: Computer) => {
  list(): Promise<{ connections: FoundConnectionItem[] }>;
  copy(
    id: string,
    revision: string,
  ): Promise<
    | ({ ok: true } & Omit<ConnectionCopySecretPayload, 'copy_token'>)
    | { ok: false; code: string; message: string; mcp_address?: string; header_name?: string }
  >;
};

const claude = (servers: object) => JSON.stringify({ mcpServers: servers });
const TOOLS = 'https://tools.invented.example/mcp';

export async function check_found_connections(
  shared: Runtime,
  open_reader: OpenReader,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'found-connections-'));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const computers: Record<string, Computer> = {
    'found-air': {
      account_home: join(root, 'air'),
      environment: { TOKEN: 'INVENTED_BEARER_KEY_1' },
    },
    'found-studio': {
      account_home: join(root, 'studio'),
      environment: { TOKEN: 'INVENTED_BEARER_KEY_2' },
    },
  };
  const bearer = 'bearer_token_env_var = "TOKEN"';
  put(
    'air/.claude.json',
    claude({
      header: { url: TOOLS, headers: { 'X-Key': 'INVENTED_HEADER_KEY_1', Accept: 'text/plain' } },
      bearer: { url: TOOLS, headers: { Authorization: 'Bearer INVENTED_BEARER_KEY_1' } },
      wrong: { url: TOOLS, headers: { Authorization: 'Bearer INVENTED_WRONG_KEY' } },
      first: { url: 'https://address.invented.example/s/INVENTED_address_key_1/mcp' },
      second: { url: 'https://address.invented.example/s/INVENTED_address_key_2/mcp' },
      open: { url: 'https://open.invented.example/mcp' },
      login: { url: 'https://sign-in.invented.example/mcp' },
      away: { url: 'https://away.invented.example/mcp', headers: { 'X-Key': 'INVENTED_AWAY_KEY' } },
      near: { url: 'http://127.0.0.1:9/mcp', headers: { 'X-Key': 'INVENTED_NEAR_KEY' } },
      empty: { url: TOOLS, headers: { 'X-Key': '${NOT_SET}' } },
      sealed: { url: 'https://address.invented.example/s/${NOT_SET}/mcp' },
    }),
  );
  put('air/.codex/config.toml', `[mcp_servers.of_codex]\nurl = "${TOOLS}"\n${bearer}\n`);
  put('studio/.codex/config.toml', `[mcp_servers.of_codex]\nurl = "${TOOLS}"\n${bearer}\n`);
  put(
    'studio/.claude.json',
    claude({ header: { url: TOOLS + '/', headers: { 'x-key': 'INVENTED_HEADER_KEY_1' } } }),
  );

  const { database } = shared;
  const config = { ...shared.config, db_path: join(root, 'home/db.sqlite') };
  mkdirSync(join(root, 'home'));
  for (const [machine_id, name] of [
    ['found-air', 'MacBook Air'],
    ['found-studio', 'Mac Studio'],
  ] as const)
    database.write((tx) =>
      tx.run(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,?,'laptop','jade',0)",
        [machine_id, name],
      ),
    );
  const children: OwnedChildProcesses = Object.create(shared.child_processes);
  children.spawn = ((command: string, args: readonly string[], options: SpawnOptions) =>
    shared.child_processes.spawn(
      command,
      ['--import', new URL('./invented_mcp_network.ts', import.meta.url).href, ...args],
      options,
    )) as OwnedChildProcesses['spawn'];
  const connections = create_connections(
    { ...shared, config },
    {},
    (settings) => new ConnectorProcess(children, settings),
  );
  const inbox = new ConnectionCopyInbox();
  let home_away = false;
  const readers = new Map(
    Object.entries(computers).map(([machine_id, computer]) => [machine_id, open_reader(computer)]),
  );
  const executor: ConstructorParameters<typeof FoundMarks>[0] = {
    async ask_discovery(machine_id, { operation, id, revision, copy_token }) {
      const reader = readers.get(machine_id);
      if (!reader) return null;
      if (operation === 'list_connections') {
        const { connections } = await reader.list();
        return {
          connections: connections.map(({ projects, ...item }) => ({
            ...item,
            ...(projects ? { projects: [...projects] } : {}),
          })),
        };
      }
      const read = await reader.copy(id!, revision!);
      if (!read.ok) {
        const { message, code, mcp_address, header_name } = read;
        return { error: message, error_code: code, mcp_address, header_name };
      }
      const payload = { ...read, copy_token: copy_token! };
      expect(inbox.deliver('another-machine', payload)).toBe(false);
      if (home_away) return { error: 'Try again.', error_code: 'home_away' };
      expect(inbox.deliver(machine_id, payload)).toBe(true);
      expect(inbox.deliver(machine_id, payload)).toBe(false);
      return {};
    },
  };
  const app = await createApp(shared.config, {
    database,
    areas: [
      {
        prefix: '/api',
        routes: found_connection_routes({
          ...{ connections, executor, copy_inbox: inbox, marks: new FoundMarks(executor) },
        }),
      },
      // Marks of its own, so it knows no look, as after a new start of the home.
      { prefix: '/api', routes: createConnectionRoutes(connections, new FoundMarks(executor)) },
    ],
  });
  const answers: string[] = [];
  const look = async () => {
    const answer = await app.inject({ method: 'GET', url: '/api/connections/found' });
    answers.push(answer.body);
    return answer.json<FoundConnectionsResponse>().items;
  };
  const old_copies = async (): Promise<Record<string, OldCopyView>> =>
    (await app.inject({ method: 'GET', url: '/api/connections/found' })).json().old_copies;
  const named = (items: readonly FoundConnectionView[], name: string, computer = 'MacBook Air') =>
    items.find((item) => item.name === name && item.computers.includes(computer))!;
  const copy = async (name: string, computer?: string) => {
    const { machine_id, id, revision } = named(await look(), name, computer);
    const answer = await app.inject({
      method: 'POST',
      url: '/api/connections/found/copy',
      payload: { machine_id, id, revision },
    });
    answers.push(answer.body);
    return answer.json();
  };
  const accounts = () =>
    connections.accounts.list().filter(({ service }) => service.includes('invented.example'));
  const before = accounts().length;
  try {
    // One key in two programs with two spellings, and on two computers, is one row.
    const found = await look();
    expect(await old_copies()).toEqual({});
    expect([...named(found, 'header').computers].sort()).toEqual(['Mac Studio', 'MacBook Air']);
    expect(named(found, 'header').programs).toEqual(['Claude Code']);
    expect(found.filter(({ name }) => name === 'of_codex')).toHaveLength(2);
    expect(found.some(({ connected }) => connected)).toBe(false);

    // Every refusal keeps nothing.
    home_away = true;
    expect((await copy('header')).error.message).toBe('Try again.');
    home_away = false;
    expect((await copy('wrong')).error.message).toBe(
      'tools.invented.example did not accept this key.',
    );
    for (const name of ['away', 'near'])
      expect((await copy(name)).error.message).toBe('Only MacBook Air can reach it.');
    expect((await copy('empty')).error.detail).toEqual({
      code: 'missing_env',
      mcp_address: TOOLS,
      header_name: 'X-Key',
    });
    expect((await copy('login')).error.detail).toEqual({
      code: 'needs_sign_in',
      mcp_address: 'https://sign-in.invented.example/mcp',
    });
    expect(accounts()).toHaveLength(before);

    const header = await copy('header');
    expect(header).toMatchObject({ state: 'active', name: null });
    expect((await copy('header')).account_id).toBe(header.account_id);

    // The variable of one computer holds the key that stands in a file. The other holds another key.
    const with_bearer = await copy('bearer');
    expect((await copy('of_codex')).account_id).toBe(with_bearer.account_id);
    expect(named(await look(), 'of_codex', 'Mac Studio').connected).toBe(false);
    expect((await copy('of_codex', 'Mac Studio')).account_id).not.toBe(with_bearer.account_id);

    // Two addresses of one host are two servers, each with its own tools.
    const [first, second] = [await copy('first'), await copy('second')];
    const tools = async ({ account_id }: { account_id: string }) =>
      (await connections.tools(account_id)).tools.map(({ tool }) => tool);
    expect(await tools(first)).toEqual(['read_notes']);
    expect(await tools(second)).toEqual(['second_tool']);

    // A server without a key has a login too, or the hourly check signs its account out.
    const open = await copy('open');
    database.write((tx) => tx.run('UPDATE connection_accounts SET checked_at=NULL'));
    await connections.accounts.check();
    expect(connections.accounts.read(open.account_id).state).toBe('active');
    expect(await tools(open)).toEqual(['read_notes']);

    // The old copy of the computer is off as soon as ours works. The switch turns it on again.
    const service = 'mcp:tools.invented.example';
    const lists = { off: [], refused: [], tools_refused: [], stays: [], in_a_run: false };
    expect((await old_copies())[service]).toEqual({
      ...{ ...lists, on: false, off: ['Codex', 'Claude Code'] },
    });
    const off_at_home = () =>
      database.read((sql) => switched_off(sql, 'found-air')).accounts.map((one) => one.service);
    const turn = async (on: unknown, of = service) =>
      (
        await app.inject({
          method: 'PUT',
          url: `/api/connections/old-copies/${encodeURIComponent(of)}`,
          payload: { on },
        })
      ).statusCode;
    expect(off_at_home()).toContain(service);
    expect(await turn(true)).toBe(200);
    expect((await old_copies())[service]!.on).toBe(true);
    expect(off_at_home()).not.toContain(service);
    expect([await turn('yes'), await turn(true, 'mcp:nobody')]).toEqual([400, 404]);
    expect(await turn(false)).toBe(200);

    // The person pastes what the file does not have. The account belongs to that row then.
    const paste = async (name: string, entered: object) => {
      const { machine_id, id } = named(await look(), name);
      const answer = await app.inject({
        method: 'POST',
        url: '/api/connections/keys',
        payload: { auth_type: 'api_key', found: { machine_id, id }, ...entered },
      });
      answers.push(answer.body);
      return answer.json();
    };
    const same_key = { fields: { apiKey: 'INVENTED_HEADER_KEY_1' }, header_name: 'X-Key' };
    expect((await paste('empty', { mcp_address: TOOLS, ...same_key })).account_id).toBe(
      header.account_id,
    );
    const address = 'https://address.invented.example/s/INVENTED_address_key_3/mcp';
    const pasted = await paste('sealed', { mcp_address: address, fields: {} });
    expect(pasted).toMatchObject({ state: 'active' });
    expect(await tools(pasted)).toEqual(['read_notes']);
    // Its key stopped, so the next one goes to the same account.
    database.write((tx) =>
      tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id=?", [
        pasted.account_id,
      ]),
    );
    expect(named(await look(), 'sealed').connected).toBe(false);
    expect((await paste('sealed', { mcp_address: address, fields: {} })).account_id).toBe(
      pasted.account_id,
    );

    expect(accounts()).toHaveLength(before + 7);
    const connected = (await look()).filter((item) => item.connected).map(({ name }) => name);
    expect(connected.sort()).toEqual(
      [
        'bearer',
        'empty',
        'first',
        'header',
        'of_codex',
        'of_codex',
        'open',
        'sealed',
        'second',
      ].sort(),
    );

    // Disconnect gives the old copy back.
    const of_open = connections.accounts.read(open.account_id).service;
    expect(off_at_home()).toContain(of_open);
    await connections.accounts.disconnect(open.account_id);
    expect(off_at_home()).not.toContain(of_open);

    // No key in an answer, the database or a file of the connector.
    await connections.close({ deadline: performance.now() / 1000 + 10 });
    const { directory } = connection_paths(config.db_path);
    const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((file) =>
      file.isFile(),
    );
    expect(files.length).toBeGreaterThan(0);
    const places = [
      ...answers,
      ...files.map((file) => readFileSync(join(file.parentPath, file.name)).toString('latin1')),
      JSON.stringify(database.read((sql) => sql.all('SELECT * FROM connection_accounts'))),
    ];
    for (const place of places) expect(place).not.toMatch(/INVENTED_\w*KEY/i);
  } finally {
    await app.close();
    await connections.close({ deadline: performance.now() / 1000 + 10 });
    rmSync(root, { recursive: true, force: true });
  }
}
