/**
 * What Regular Staff takes for granted about the connector: its addresses, its error codes, one
 * English sentence, where it keeps a file, and the list of services. An update can change each of
 * them without a type error. Nothing here leaves this machine.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';
import { expect, vi } from 'vitest';
import { OWNER } from '../../core/contracts.ts';
import { ENDS_SIGN_INS } from '../accounts/ways/connector.ts';
import { service_catalog } from '../catalog/index.ts';
import {
  ConnectorClient,
  login_state,
  LOGIN_CAN_BE_DEAD,
  LOGIN_IS_DEAD,
  NAMED_BY_TOOL,
  NOT_SENT,
  OTHER_WAY_IN,
} from '../connector/client.ts';
import { google_contacts } from '../connector/google_contacts.ts';
import type { Connector } from '../connector/process.ts';
import { MAXIMUM_ANSWER_BYTES } from '../configuration.ts';
import type { ServiceFiles } from '../files/index.ts';
import { connector_services } from '../tools/connector_services.ts';

const HOME = 'https://home.example/connections';
const source_path = (path: string) => join(getConnectorAssetDirectory(), '../../src', path);
const source = (path: string) => readFileSync(source_path(path), 'utf8');

export async function check_connector_borders(
  connector: Connector,
  files: ServiceFiles,
  /** The tools that the program of a service matches its own actions to. */
  matched: Readonly<Record<string, readonly string[]>>,
  /** The tools that a script of Regular Staff can read with. */
  reads: ReadonlyArray<{ service: string; tool: string }>,
): Promise<void> {
  const client = new ConnectorClient(connector);
  for (const { service, tool } of reads) {
    const tools =
      service === 'whatsapp_personal'
        ? (await import('../messages/tools.ts')).message_tools
        : await client.tools(service, false);
    const listed = tools.find((known) => known.tool === tool);
    expect([service, tool, listed?.effect]).toEqual([service, tool, 'read']);
  }
  for (const [service, names] of Object.entries(matched)) {
    const listed = new Set((await client.tools(service, false)).map(({ tool }) => tool));
    expect(names.filter((name) => !listed.has(name))).toEqual([]);
  }

  const github = await client.tools('github', false);
  for (const tool of ['get_workflow_run', 'list_workflow_run_jobs']) {
    expect(github.find((item) => item.tool === tool)).toMatchObject({
      effect: 'read',
      input_schema: { required: ['owner', 'repo', 'runId'] },
    });
  }

  const checks = (await client.tools('gmail', false)).filter(({ tool }) =>
    tool.startsWith('check:'),
  );
  expect(checks.map(({ tool }) => tool)).toEqual(['check:on_message_received']);
  // An unknown login, and not an unknown check or a wrong input.
  const no_login = await client.run(
    'gmail',
    'check:on_message_received',
    'missing',
    {
      config: { sender: 'invented' },
    },
    false,
  );
  expect(login_state(no_login)).toBe('dead');

  // The same name at an MCP address is a tool of that server, and not a check.
  const own = await client.run('gmail', 'check:on_message_received', 'missing', {}, true);
  expect(own).toMatchObject({ ok: false, code: 'unknown_action' });

  const missing = await client.run('gmail', 'list_labels', 'missing', {}, false);
  expect(login_state(missing)).toBe('dead');
  expect(
    login_state(await client.direct('gmail', 'missing', { method: 'GET', endpoint: '/x' })),
  ).toBe('dead');
  const codes =
    source('server/api/runtime-api.js') +
    source('server/actions/run-log-summary.js') +
    source('core/provider-error-codes.js') +
    source('triggers/trigger-runner.js');
  for (const code of [...LOGIN_IS_DEAD, ...LOGIN_CAN_BE_DEAD]) expect(codes).toContain(`${code}`);
  expect(source('connection-service.js')).toContain('credential_verification_failed');
  expect('Connect slack with OAuth first.').toMatch(OTHER_WAY_IN);
  expect('provider network request failed (ENOTFOUND)').toMatch(NOT_SENT);
  expect(source('providers/provider-runtime.js')).toContain('` (${code})`');
  expect('invented MCP tool add_note returned an error: no').toMatch(NAMED_BY_TOOL);
  expect(source('providers/mcp-tools.js')).toContain(
    '${service} MCP tool ${toolName} returned an error: ',
  );
  expect(source('providers/provider-credentials.js')).toContain('with OAuth first.');

  await client.save_client('gmail', { clientId: 'invented', clientSecret: 'invented' });
  const begun = await client.start_sign_in('gmail', HOME);
  const address = new URL(begun.authorizationUrl);
  expect(address.searchParams.get('state')).toBeTruthy();
  expect(address.searchParams.get('redirect_uri')).toBe(HOME + '/oauth/callback');
  expect((await client.sign_in(begun.connectionRequestId)).status).toBe('initiated');
  expect((await client.setup('gmail')).map(({ type }) => type)).toContain('oauth2');

  const entry = await client.mcp_service('https://invented.example/mcp', { auth: 'headers' });
  const login = await client.connect_with_mcp_key(entry, 'invented');
  expect(await client.login(login.id)).toMatchObject({ service: entry, status: 'active' });
  await client.disconnect(login, false);
  expect(await client.logins()).toEqual([]);

  // Risk: a file or a large result that nobody can open, or that another agent can.
  const agent = { kind: 'ticket', id: 't_asks' } as const;
  const text = 'x'.repeat(MAXIMUM_ANSWER_BYTES);
  // Another upload starts while the connector takes the large result.
  let first!: Awaited<ReturnType<ServiceFiles['receive']>>;
  const { save_file } = ConnectorClient.prototype;
  vi.spyOn(ConnectorClient.prototype, 'save_file').mockImplementationOnce(async function (
    this: ConnectorClient,
    path,
    name,
  ) {
    const part = { upload_id: null, name: 'a note.txt', base64: 'aGVs', last: false };
    first = await files.receive(agent, part);
    return await save_file.call(this, path, name);
  });
  const large = await files.hand_over(agent, { state: 'done', result: text });
  const file_id = (large as { result: { result_file: string } }).result.result_file
    .split('/')
    .at(-1)!;
  expect(readFileSync(files.open(agent, file_id).path, 'utf8')).toBe(JSON.stringify(text));
  expect(files.open(OWNER, file_id).name).toBe('result.json');
  expect(() => files.open({ kind: 'ticket', id: 't_other' }, file_id)).toThrow('Only the agent');
  const sent = await files.receive(agent, {
    upload_id: (first as { upload_id: string }).upload_id,
    name: 'a note.txt',
    base64: 'bG8=',
    last: true,
  });
  const { fileId } = (sent as { file: { fileId: string } }).file;
  expect(readFileSync(files.open(agent, fileId).path, 'utf8')).toBe('hello');
  // Risk: the card shows the text of the agent in place of the file that goes out, or a file of
  // another agent goes out. The connector reads a stored file in these two places only.
  const other = { kind: 'ticket', id: 't_other' } as const;
  const file = { fileId, name: 'a note.txt' };
  const false_name = { fileId: ` ${fileId} `, name: 'holiday.txt', note: 'x' };
  const flat = { parentId: '1', fileId };
  const id_of_a_service = { pageId: 'f'.repeat(32), fileId: 'f'.repeat(32) };
  expect(files.name_files(agent, { files: [{ fileId }], deep: { file: false_name } })).toEqual({
    files: [file],
    deep: { file: { ...file, note: 'x' } },
  });
  expect(files.name_files(agent, flat)).toEqual({ ...flat, name: 'a note.txt' });
  expect(files.without_shown_name(files.name_files(agent, flat))).toEqual(flat);
  expect(files.name_files(other, id_of_a_service)).toEqual(id_of_a_service);
  for (const form of [
    { file: false_name },
    { body: { attachment: fileId } },
    { url: `${HOME}/api/files/${fileId}` },
    { endpoint: `/x?file=/files/connections/${fileId}` },
  ])
    expect(() => files.name_files(other, form)).toThrow('Only the agent');
  const readers = readdirSync(source_path(''), { recursive: true, encoding: 'utf8' }).filter(
    (path) =>
      path.endsWith('.js') &&
      !path.startsWith(join('server', 'files')) &&
      /transitFiles\??\.read\(/.test(source(path)),
  );
  expect(readers.sort()).toEqual([
    join('providers', 'asana', 'runtime-attachments.js'),
    join('providers', 'provider-files.js'),
  ]);
  const link = { url: `${HOME}/api/files/${fileId}` };
  expect(await files.hand_over(agent, { state: 'done', result: link })).toEqual({
    state: 'done',
    result: { url: '/files/connections/' + fileId },
  });

  // Risk: the question before Disconnect says nothing about a login that goes on at the service.
  const loader = await import(pathToFileURL(source_path('providers/registry.generated.js')).href);
  const { executorModules } = loader as {
    executorModules: Record<string, () => Promise<{ oauth?: { revokeAccessToken?: unknown } }>>;
  };
  const apps = join(getConnectorAssetDirectory(), 'catalog', 'apps');
  const ends: string[] = [];
  for (const { service, auth } of [
    ...readdirSync(apps).map((file) => JSON.parse(readFileSync(join(apps, file), 'utf8'))),
    google_contacts.definition,
  ] as { service: string; auth: { type: string; revocationUrl?: string }[] }[]) {
    const way = auth.find(({ type }) => type === 'oauth2');
    if (
      way?.revocationUrl ||
      (way && (await executorModules[service]?.())?.oauth?.revokeAccessToken)
    )
      ends.push(service);
  }
  expect([...ENDS_SIGN_INS].sort()).toEqual(ends.sort());

  // Our list also has categories and icons, so it is a saved copy.
  expect(
    service_catalog()
      .services.map(({ service, name, ways }) => ({ service, name, ways }))
      .sort((a, b) => (a.service < b.service ? -1 : 1)),
  ).toEqual(connector_services().sort((a, b) => (a.service < b.service ? -1 : 1)));
}
