import { createConversationRoutes } from '../conversation/routes.ts';
import { prove_skill_transfer } from './testing/skill_transfer.ts';
import { add_account } from '../agent_accounts/index.ts';
import { machine_event_routes } from '../environments/vps_metrics/routes.ts';
import { failure_sources } from '../environments/vps_metrics/data/failure_sources.ts';
import { routes as messages } from '../message_delivery/routes.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import {
  attachment_test_core,
  prove_message_attachment_delivery,
} from './testing/message_attachment_delivery.ts';
import { routes as files } from '../files/routes.ts';
import { prove_file_copies } from './testing/file_copies.ts';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readFileSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { MachineServerLink } from '../server_link/machine.ts';
import { FILE_TRANSFER_STALL_SECONDS } from './configuration.ts';
import { write_credential } from './credential_file.ts';
import { FileHasher } from './file_hasher.ts';
import { FilesService } from './machine/files.ts';
import { MachineFileTransport } from './machine/transport/files.ts';
import { request, type IncomingMessage } from 'node:http';
import { duplexPair } from 'node:stream';
import { accept_machine_link } from '../machine_link/home.ts';
import { MachineLink } from '../machine_link/multiplexer.ts';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { MachinePreviews } from '../previews/machine.ts';
import { createPreviewRoutes } from '../previews/routes.ts';
import { issue_launch_token } from '../agent_identity/data.ts';
import { decode_json } from './protocol.ts';
import type { WireValue } from './contracts.ts';
import { expect, test, vi } from 'vitest';
import { createApp } from '../app.ts';
import { RealClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { clear_abandoned_server_state } from '../core/abandoned_state_cleanup.ts';
import type { MachineUpdateServiceContract } from '../environments/updates/machine/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID, parse_identity } from '../execution_identity.ts';
import {
  issue_home_machine_credential,
  replace_credential,
} from '../machines/executor_credentials.ts';
import { create, fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
import { HomeExecutorRegistry } from './registry.ts';
import {
  earlier_executor_link_socket_path,
  executor_link_socket_path,
  open_executor_links,
} from '../core/http/executor_link.ts';
import { MachineHttpClient } from './machine/transport/http.ts';
import { read_bounded } from './machine/transport/sessions.ts';
import { prove_prompt_input_delivery } from './testing/prompt_input_delivery.ts';

const unexpected_conversation_work = async () => {
  throw new Error('No conversation work belongs to this proof');
};
const no_conversation_work = {
  emit_answer: unexpected_conversation_work,
  retire_replaced_remote_child: unexpected_conversation_work,
  confirm_remote_child_termination: unexpected_conversation_work,
  confirm_remote_prompt_accepted: unexpected_conversation_work,
  reconcile_remote_command: unexpected_conversation_work,
  stop_interrupted_remote_child: unexpected_conversation_work,
};
const MAC_LEASE = {
  process_id: 1,
  mac_wall_clock_ms: 0,
  queue_depth: 0,
  oldest_item_age_ms: null,
  waiting_conversations: [],
  waiting_conversations_truncated: false,
  working_turns: [],
  admission_stopped: false,
  cleanup_uncertainties: [],
};
async function mac_server(database: ReturnType<typeof fixture>) {
  const path = fixture_path(database);
  const registry = new HomeExecutorRegistry(database, new RealClock(), {
    db_path: path,
    changes: new ChangeSignal(),
    media_signal: new AbortController().signal,
  });
  const ensure = registry.ensure.bind(registry);
  registry.ensure = async (machine_id) => {
    const endpoint = await ensure(machine_id);
    endpoint.runs.conversations = no_conversation_work;
    return endpoint;
  };
  database.read((sql) => registry.load(sql));
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
    // Installed settings can still hold the old name of the Mac.
    REGULAR_STAFF_EXECUTOR_ID: 'old-name',
    REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: 'owner@example.com',
    REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: 'https://localhost',
  });
  const app = await createApp(config, { database, executor: registry });
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const identity = {
    application_revision: 'c'.repeat(40),
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    executor_incarnation: incarnation,
  };
  const post = (url: string, headers: Record<string, string>, payload: object) =>
    app.inject({
      method: 'POST',
      url,
      remoteAddress: '127.0.0.1',
      headers: { 'Tailscale-User-Login': 'owner@example.com', ...headers },
      payload,
    });
  return {
    registry,
    identity,
    post,
    lease: async (name: string, credential?: string) =>
      (
        await post(
          '/api/executor/lease',
          {
            'X-Regular-Staff-Executor-ID': name,
            'X-Regular-Staff-Executor-Incarnation': incarnation,
            'X-Regular-Staff-Executor-Protocol': String(PROTOCOL_VERSION),
            ...(credential ? { 'X-Regular-Staff-Executor-Credential': credential } : {}),
          },
          { ...MAC_LEASE, identity },
        )
      ).statusCode,
    async close() {
      await registry.stop({ deadline: performance.now() / 1000 + 5 });
      await registry.settled();
      await app.close();
    },
  };
}

// Risk: a failed update returns to the version before, and the home locks that version out
// (072d68031).
test('the first requests of the version before change no credential, and its saved one checks in', async () => {
  const database = fixture();
  const { credential } = database.write((tx) => replace_credential(tx, ORIGINAL_MAC_MACHINE_ID));
  const home = await mac_server(database);
  const unexpected = () => {
    throw new Error('No archive or preparation belongs to this proof');
  };
  const service: MachineUpdateServiceContract = {
    platform: 'linux',
    current_app_sha: null,
    messages_helper: async () => unexpected(),
    machine_states: () => [],
    home_may_stop: unexpected,
    retry_machine: unexpected,
    for_machine: () => service,
    prepare: async () => unexpected(),
    settled: () => Promise.resolve(),
    check: () => ({ schema_version: 1, target: null, prefetch: null }),
    status: () => null,
    archive: unexpected,
    prefetch_archive: unexpected,
    authorize: vi.fn(() => 120_000),
    report: vi.fn((report: Parameters<MachineUpdateServiceContract['report']>[0]) => ({
      request_id: report.request_id,
      target_revision: report.application_revision,
      phase: report.phase,
      detail: null,
    })),
  };
  home.registry.bind_updates(service);
  const row = () =>
    database.read((sql) =>
      sql.get('SELECT * FROM machine_executor_credentials WHERE machine_id=?', [
        ORIGINAL_MAC_MACHINE_ID,
      ]),
    );
  const before = row();
  const named = { 'X-Regular-Staff-Executor-ID': ORIGINAL_MAC_MACHINE_ID };
  const keyed = { ...named, 'X-Regular-Staff-Executor-Credential': credential };
  const trial = { request_id: 'trial', application_revision: 'a'.repeat(40) };
  try {
    const authorize = (headers: Record<string, string>) =>
      home.post('/api/executor/update/authorize', headers, {
        ...trial,
        archive_sha256: 'b'.repeat(64),
        identity: home.identity,
      });
    expect(
      (await authorize({ ...keyed, 'X-Regular-Staff-Executor-Credential': 'invalid' })).statusCode,
    ).toBe(403);
    expect(service.authorize).not.toHaveBeenCalled();
    const authorized = await authorize(keyed);
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json()).toEqual({ remaining_ms: 120_000 });
    const current = await home.post('/api/executor/update', keyed, { ...trial, phase: 'current' });
    expect(current.json()).toEqual({ confirmed: true });
    expect(row()).toEqual(before);

    // It asks for a credential at each start, and later closes its old sign-in. A refusal makes it
    // go on with its saved credential.
    for (const [url, headers] of [
      ['/api/executor/credential', named],
      ['/api/executor/credential/handover/close', keyed],
    ] as const)
      expect((await home.post(url, headers, home.identity)).statusCode).toBe(404);
    expect(await home.lease(ORIGINAL_MAC_MACHINE_ID, credential)).toBe(200);
    expect(row()).toEqual(before);

    expect(await home.lease(ORIGINAL_MAC_MACHINE_ID)).toBe(403);
    expect(await home.lease('old-name')).toBe(403);
    expect(await home.lease('old-name', credential)).toBe(403);
  } finally {
    await home.close();
  }
});

test('a machine that a restored database refuses takes a new credential and checks in', async () => {
  const database = fixture();
  const ticket = create(database);
  const replace = () =>
    database.write((tx) => replace_credential(tx, ORIGINAL_MAC_MACHINE_ID)).credential;
  const row = () =>
    database.read((sql) =>
      sql.get<Record<string, unknown>>(
        'SELECT * FROM machine_executor_credentials WHERE machine_id=?',
        [ORIGINAL_MAC_MACHINE_ID],
      ),
    )!;
  replace();
  const snapshot = row();
  const present = replace();
  database.write((tx) => {
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [ORIGINAL_MAC_MACHINE_ID, ticket.id]);
    tx.run('UPDATE machine_executor_credentials SET credential_sha256=? WHERE machine_id=?', [
      String(snapshot.credential_sha256),
      ORIGINAL_MAC_MACHINE_ID,
    ]);
  });
  const home = await mac_server(database);
  try {
    expect(await home.lease(ORIGINAL_MAC_MACHINE_ID, present)).toBe(403);
    const credential = replace();
    expect(await home.lease(ORIGINAL_MAC_MACHINE_ID, present)).toBe(403);
    expect(await home.lease(ORIGINAL_MAC_MACHINE_ID, credential)).toBe(200);
    expect(home.registry.is_present(ORIGINAL_MAC_MACHINE_ID)).toBe(true);
    expect(
      database.read((sql) => sql.get('SELECT machine_id FROM tickets WHERE id=?', [ticket.id])),
    ).toEqual({ machine_id: ORIGINAL_MAC_MACHINE_ID });
    // The previous version reads the closing time, so a new credential must keep it.
    expect(row()).toMatchObject({
      legacy_closed_at_ms: expect.any(Number),
      pending_credential: null,
    });
  } finally {
    await home.close();
  }
});

// The file sync has no child and no conversation. Inject proves its real route, executor
// admission, and Ticket ownership check together with the served folder.
test('a machine reports work and saves files for its own Tickets only', async () => {
  const database = fixture(),
    path = fixture_path(database);
  const grant = database.write((tx) => replace_credential(tx, ORIGINAL_MAC_MACHINE_ID));
  const own = create(database),
    foreign = create(database);
  database.write((tx) => {
    issue_home_machine_credential(tx, 'linux');
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [ORIGINAL_MAC_MACHINE_ID, own.id]);
  });
  const registry = new HomeExecutorRegistry(database, new RealClock(), {
    db_path: path,
    changes: new ChangeSignal(),
    media_signal: new AbortController().signal,
  });
  database.read((sql) => registry.load(sql));
  for (const machine_id of [ORIGINAL_MAC_MACHINE_ID, HOME_MACHINE_ID])
    registry.get(machine_id)!.runs.conversations = no_conversation_work;
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: 'owner@example.com',
    REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: 'https://localhost',
  });
  const app = await createApp(config, { database, executor: registry });
  const identity = {
    protocol_version: PROTOCOL_VERSION,
    application_revision: 'a'.repeat(40),
    spool_format_version: 5,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    connection_generation: 0,
  };
  const headers = {
    'Tailscale-User-Login': 'owner@example.com',
    'X-Regular-Staff-Executor-ID': ORIGINAL_MAC_MACHINE_ID,
    'X-Regular-Staff-Executor-Credential': grant.credential,
    'X-Regular-Staff-Executor-Incarnation': identity.executor_incarnation,
    'X-Regular-Staff-Executor-Protocol': String(PROTOCOL_VERSION),
  };
  const bytes = Buffer.from('report bytes');
  const request = (method: 'PUT' | 'DELETE', ticket_id: string, relative_path: string) => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return app.inject({
      method,
      url: `/api/executor/ticket-files/${sha256}`,
      remoteAddress: '127.0.0.1',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
        'X-Regular-Staff-File-Upload': Buffer.from(
          JSON.stringify({
            scope: 'ticket',
            owner_id: ticket_id,
            relative_path,
            sha256,
            byte_count: bytes.byteLength,
          }),
        ).toString('base64url'),
      },
      ...(method === 'PUT' ? { payload: bytes } : {}),
    });
  };
  const served = (ticket_id: string) =>
    join(dirname(path), 'files/tickets', ticket_id, 'artifacts/report.txt');
  const lease = (protocol_version: number, later: object = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/executor/lease',
      remoteAddress: '127.0.0.1',
      headers,
      payload: {
        identity: { ...identity, protocol_version, ...later },
        process_id: 1,
        mac_wall_clock_ms: Date.now(),
        queue_depth: 0,
        oldest_item_age_ms: null,
        waiting_conversations: [],
        waiting_conversations_truncated: false,
        working_turns: [],
        admission_stopped: false,
        cleanup_uncertainties: [],
        ...later,
      },
    });
  try {
    expect((await lease(PROTOCOL_VERSION)).statusCode).toBe(200);
    // A changed executable can only invalidate its own machine's card. No models cross this route.
    const notification = (selected: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/executor/backends/example/changed',
        remoteAddress: '127.0.0.1',
        headers: selected,
      });
    expect(
      (await notification({ ...headers, 'X-Regular-Staff-Executor-Credential': 'invalid' }))
        .statusCode,
    ).toBe(403);
    expect((await notification(headers)).statusCode).toBe(404);
    const catalog = registry.get(ORIGINAL_MAC_MACHINE_ID)!.catalog;
    const reread = vi.spyOn(catalog, 'snapshot').mockResolvedValue({} as never);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/executor/backends/antigravity/changed',
          remoteAddress: '127.0.0.1',
          headers,
        })
      ).statusCode,
    ).toBe(202);
    const read_again = { refresh: true, after_change: true };
    expect(reread).toHaveBeenCalledExactlyOnceWith('antigravity', {
      ...read_again,
      account_id: 'antigravity',
    });
    const changed = async () => {
      reread.mockClear();
      const url = '/api/executor/backends/codex/changed';
      const options = { method: 'POST', url, remoteAddress: '127.0.0.1', headers } as const;
      expect((await app.inject(options)).statusCode).toBe(202);
      return reread.mock.calls.map(([, { account_id }]) => account_id);
    };
    const { account_id: work } = database.write((tx) =>
      add_account(tx, { program: 'codex', name: 'Work', now: 1 }),
    );
    expect(await changed()).toEqual(['codex']);
    database.write((tx) =>
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true'))",
      ),
    );
    expect(await changed()).toEqual(['codex', work]);
    reread.mockRestore();
    // The authenticated endpoint owns this transient provider code, not its durable mailbox.
    const controls = registry.get(ORIGINAL_MAC_MACHINE_ID)!.backend_controls;
    let secret_id = '';
    let release_secret!: () => void;
    const secret_gate = new Promise<void>((resolve) => {
      release_secret = resolve;
    });
    const submit = vi.spyOn(controls, 'request').mockImplementation(async (request) => {
      secret_id = request.secret_id!;
      await secret_gate;
      return { sign_in: null };
    });
    const submitted = controls.submit_return_url(
      { backend_key: 'antigravity' },
      'session',
      'http://localhost/?code=private-provider-code',
    );
    const secret_path = `/api/executor/backend-secrets/${secret_id}`;
    const fetch_secret = (selected_headers: Record<string, string>) =>
      app.inject({
        method: 'GET',
        url: secret_path,
        remoteAddress: '127.0.0.1',
        headers: selected_headers,
      });
    try {
      expect(
        (await fetch_secret({ ...headers, 'X-Regular-Staff-Executor-Credential': 'invalid' }))
          .statusCode,
      ).toBe(403);
      expect(
        (
          await fetch_secret({
            ...headers,
            'X-Regular-Staff-Executor-Incarnation': '22222222-2222-4222-8222-222222222222',
          })
        ).statusCode,
      ).toBe(409);
      const answer = await fetch_secret(headers);
      expect(answer.statusCode).toBe(200);
      expect(answer.headers['cache-control']).toBe('no-store');
      expect(answer.json()).toEqual({ return_url: 'http://localhost/?code=private-provider-code' });
      expect((await fetch_secret(headers)).statusCode).toBe(410);
    } finally {
      release_secret();
      await submitted;
      submit.mockRestore();
    }
    // A half-finished upload in the old folder of Mac 1 goes at the start.
    const old_folder = join(dirname(path), 'executor-uploads');
    mkdirSync(old_folder, { recursive: true });
    writeFileSync(join(old_folder, '.incoming-old'), bytes.subarray(0, 6));
    await clear_abandoned_server_state(path);
    expect(existsSync(old_folder)).toBe(false);
    expect((await request('PUT', own.id, 'artifacts/report.txt')).statusCode).toBe(204);
    expect(readFileSync(served(own.id))).toEqual(bytes);
    const refused = await request('PUT', foreign.id, 'artifacts/report.txt');
    expect(refused.statusCode).toBe(403);
    expect(existsSync(served(foreign.id))).toBe(false);
    expect((await request('PUT', own.id, 'build/app.bin')).statusCode).toBe(400);
    expect((await request('DELETE', foreign.id, 'artifacts/report.txt')).statusCode).toBe(403);
    expect((await request('DELETE', own.id, 'artifacts/report.txt')).statusCode).toBe(204);
    expect(existsSync(served(own.id))).toBe(false);
    // Risk: one machine uses another machine's status (e65ef0a9b). Its only test went with the
    // Python suite in b97642730. The refusal must also leave the other machine as it was.
    const home = registry.get(HOME_MACHINE_ID)!;
    const home_child = {
      executor_incarnation: '33333333-3333-4333-8333-333333333333',
      child_id: 'home-child',
      conversation_id: 'home-conversation',
    };
    const home_lease = (reported: object) =>
      home.presence.accept_lease({
        identity: { ...identity, executor_incarnation: home_child.executor_incarnation },
        process_id: 2,
        mac_wall_clock_ms: Date.now(),
        queue_depth: 0,
        oldest_item_age_ms: null,
        waiting_conversations: [],
        waiting_conversations_truncated: false,
        working_turns: [],
        admission_stopped: false,
        cleanup_uncertainties: [],
        ...reported,
      });
    await home_lease({});
    home.runs.store.register_child(home_child, 'ticket', foreign.id, 1);
    database.write((tx) =>
      tx.run('UPDATE machine_runs SET turn_number=1 WHERE conversation_id=?', [
        home_child.conversation_id,
      ]),
    );
    const working_turns = [
      {
        child: home_child,
        turn: { conversation_id: home_child.conversation_id, turn_number: 1 },
        tool_running: false,
      },
    ];
    await home_lease({ working_turns });
    const status = () => ({
      home: structuredClone(home.presence.record()),
      waits: home.presence.tracked_waits(),
      saved: database.read((sql) =>
        sql.all('SELECT * FROM machine_presence WHERE machine_id=?', [HOME_MACHINE_ID]),
      ),
      runs: database.read((sql) => sql.all('SELECT * FROM machine_runs')),
    });
    const before = status();
    expect(before.waits).toHaveLength(1);
    for (const reported of [
      { working_turns },
      {
        waiting_conversations: [
          { conversation_id: home_child.conversation_id, oldest_sequence: 1 },
        ],
      },
    ]) {
      const answer = await lease(PROTOCOL_VERSION, reported);
      expect(answer.statusCode).toBe(403);
      expect(answer.json().error.message).toBe("lease references another machine's work");
      expect(status()).toEqual(before);
    }
    // An old cleanup record names work that left this machine. The check-in still counts, the
    // record stays with this machine, and an unchanged record is logged once.
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const record = {
      ticket_id: foreign.id,
      conversation_id: home_child.conversation_id,
      reason: 'Recorded tool remains',
    };
    for (let count = 0; count < 2; count++)
      expect((await lease(PROTOCOL_VERSION, { cleanup_uncertainties: [record] })).statusCode).toBe(
        200,
      );
    expect(warnings.mock.calls.filter(([line]) => String(line).includes(foreign.id))).toHaveLength(
      1,
    );
    warnings.mockRestore();
    const machine = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
    expect(machine.presence.is_present()).toBe(true);
    expect(machine.health().cleanup_uncertainties).toEqual([record]);
    expect(status()).toEqual(before);
    // Risk: an old process writes over a Ticket that moved. An earlier assignment is no authority.
    expect((await request('PUT', own.id, 'artifacts/report.txt')).statusCode).toBe(204);
    database.write((tx) => {
      tx.run("INSERT INTO executor_child_assignments VALUES (?,'old','old','ticket',?,1,2,NULL)", [
        identity.executor_incarnation,
        own.id,
      ]);
      tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [HOME_MACHINE_ID, own.id]);
    });
    writeFileSync(served(own.id), 'newer file');
    for (const method of ['PUT', 'DELETE'] as const)
      expect((await request(method, own.id, 'artifacts/report.txt')).statusCode).toBe(403);
    // Risk: the Ticket returns, and this machine's old copy replaces the newer file. The home takes
    // nothing from a machine that does not have the home's files yet.
    database.write((tx) =>
      apply(tx, 'move', own.id, {
        machine_id: ORIGINAL_MAC_MACHINE_ID,
        proof: { published_branch: null, published_revision: null },
        now: 1,
      }),
    );
    for (const method of ['PUT', 'DELETE'] as const)
      expect((await request(method, own.id, 'artifacts/report.txt')).statusCode).toBe(403);
    expect(readFileSync(served(own.id), 'utf8')).toBe('newer file');
    // The machine reads the files of its own Ticket only, and says when it has them.
    // One machine's checkout record never goes to another machine.
    const folder = dirname(served(own.id));
    mkdirSync(join(folder, '../logs'));
    writeFileSync(join(folder, '../logs/.panels-checkout.json'), 'one machine');
    // What the home cannot send is named, and the other files still go.
    writeFileSync(join(folder, 'private.txt'), 'closed');
    chmodSync(join(folder, 'private.txt'), 0o000);
    mkdirSync(join(folder, 'closed'), { mode: 0o000 });
    symlinkSync('/nowhere', join(folder, 'link'));
    const files_unsent = ['artifacts/closed', 'artifacts/link', 'artifacts/private.txt'];
    // The real client of a machine, which refuses an answer without the server's identity.
    const socket_path = executor_link_socket_path(path);
    const link = await open_executor_links(app.server, path);
    const machine_root = join(dirname(path), 'reading-machine');
    mkdirSync(machine_root);
    const client = new MachineHttpClient(socket_path, ORIGINAL_MAC_MACHINE_ID, identity, {
      server_link: new MachineServerLink(machine_root, socket_path),
    });
    const credential = join(machine_root, 'credential.json');
    await write_credential(credential, grant.credential);
    await client.use_saved_credential(credential);
    const machine_files = new FilesService();
    const transport = new MachineFileTransport(client, machine_files);
    try {
      const forbidden = { status: 403 };
      await expect(transport.list_ticket_files(foreign.id)).rejects.toMatchObject(forbidden);
      await expect(transport.confirm_ticket_files(foreign.id)).rejects.toMatchObject(forbidden);
      const newer = Buffer.from('newer file');
      const listed = await transport.list_ticket_files(own.id);
      const file = {
        scope: 'ticket' as const,
        owner_id: own.id,
        relative_path: 'artifacts/report.txt',
        sha256: createHash('sha256').update(newer).digest('hex'),
        byte_count: newer.byteLength,
      };
      expect(listed).toEqual({
        files: [file],
        unsent: [
          { relative_path: 'artifacts/closed', reason: 'unreadable' },
          { relative_path: 'artifacts/link', reason: 'not_a_file' },
          { relative_path: 'artifacts/private.txt', reason: 'unreadable' },
        ],
      });
      // A disk can fail for a moment, so one failed read names no file.
      vi.spyOn(FileHasher.prototype, 'digest').mockRejectedValueOnce(
        Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }),
      );
      expect((await transport.list_ticket_files(own.id)).files).toEqual([file]);
      // The home hashes a very large file in silence. The list says that it still works.
      const hashed = Promise.withResolvers<void>();
      vi.spyOn(registry.get(ORIGINAL_MAC_MACHINE_ID)!, 'ticket_files').mockImplementationOnce(
        async function* () {
          await hashed.promise;
          yield { file };
        },
      );
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      let lines = '';
      const slow = client.sessions.request(
        { loop: 'downloads', method: 'GET', path: `/api/executor/tickets/${own.id}/files` },
        client.headers,
        async (response) => {
          for await (const part of response) lines += part;
        },
      );
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      vi.advanceTimersByTime(FILE_TRANSFER_STALL_SECONDS * 1000 - 1);
      await vi.waitFor(() => expect(lines).toMatch(/^({}\n){3,}$/));
      hashed.resolve();
      await slow;
      vi.useRealTimers();
      expect(JSON.parse(lines.replaceAll('{}\n', ''))).toEqual({ file });
      const target = join(machine_root, 'report.txt');
      await expect(
        transport.download_ticket_file({ ...file, byte_count: 1 }, target),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        transport.download_ticket_file({ ...file, owner_id: foreign.id }, target),
      ).rejects.toMatchObject(forbidden);
      await transport.download_ticket_file(file, target);
      expect(readFileSync(target)).toEqual(newer);
      // The socket takes a short file at once. Only the home's answer says that it moved.
      const moved = vi.fn();
      await expect(
        transport.upload_ticket_file(file, target, undefined, moved),
      ).rejects.toMatchObject(forbidden);
      expect(moved).not.toHaveBeenCalled();
      await transport.confirm_ticket_files(own.id);
    } finally {
      const stop = { deadline: performance.now() / 1000 + 5 };
      await client.stop(stop);
      await machine_files.stop(stop);
      await link!.close();
    }
    // Large files can take longer than one answer of the old machine. The same question goes again.
    expect((await lease(PROTOCOL_VERSION, { supports_work_moves: true })).statusCode).toBe(200);
    const { mailbox } = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
    const proof = { published_branch: null, published_revision: null };
    const answers = vi
      .spyOn(mailbox, 'wait_result')
      .mockResolvedValueOnce({
        work_move_result: { proof: null, error: 'still sends', files_sending: true },
      } as never)
      .mockResolvedValueOnce({
        work_move_result: { proof, error: null, files_refused: ['artifacts/large.bin'] },
      } as never)
      .mockResolvedValueOnce({ work_move_result: { proof: null, error: 'home is away' } } as never);
    const source = { kind: 'ticket' as const, id: own.id };
    expect(await registry.work_move_source(ORIGINAL_MAC_MACHINE_ID, source)).toEqual({
      ...proof,
      files_refused: ['artifacts/large.bin'],
      files_unsent,
    });
    chmodSync(join(folder, 'closed'), 0o700);
    await expect(registry.work_move_source(ORIGINAL_MAC_MACHINE_ID, source)).rejects.toThrow(
      'home is away',
    );
    // Risk: the files of the last move never arrived, so what this machine has is from an earlier stay.
    const older = { published_branch: 'review', published_revision: 'b'.repeat(40) };
    answers.mockResolvedValue({
      work_move_result: {
        proof: { ...older, further: [{ name: 'new-here', ...older }] },
        error: null,
      },
    } as never);
    database.write((tx) =>
      tx.run(
        "INSERT INTO projects(id,name,created_at,updated_at) VALUES('project_moved','Moved',0,0)",
      ),
    );
    const know = (awaits: number, revision: string | null) =>
      database.write((tx) =>
        tx.run(
          "UPDATE tickets SET project_id='project_moved',files_await_machine=?,move_id=?,published_revision=? WHERE id=?",
          [awaits, 'move-1', revision, own.id],
        ),
      );
    const answered = () => registry.work_move_source(ORIGINAL_MAC_MACHINE_ID, source);
    know(1, 'a'.repeat(40));
    expect(await answered()).toMatchObject({
      ...proof,
      further: [{ name: 'new-here', ...older }],
    });
    know(1, null);
    expect(await answered()).toMatchObject(older);
    know(0, 'a'.repeat(40));
    expect(await answered()).toMatchObject(older);
    database.write((tx) => tx.run('UPDATE tickets SET project_id=NULL WHERE id=?', [own.id]));
    answers.mockRestore();
    // Back on this machine, a removal names the version that this machine sent. The newer stays.
    expect((await request('DELETE', own.id, 'artifacts/report.txt')).statusCode).toBe(204);
    expect(readFileSync(served(own.id), 'utf8')).toBe('newer file');
    // Additive capability leaves compatible historical work admitted without granting moves.
    for (const protocol_version of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION]) {
      expect(parse_identity({ ...identity, protocol_version }).supports_work_moves).toBe(false);
      expect(
        parse_identity({ ...identity, protocol_version, supports_work_moves: true })
          .supports_work_moves,
      ).toBe(true);
    }
    expect(() => parse_identity({ ...identity, supports_work_moves: 'true' })).toThrow(
      'capability has wrong type',
    );
    // An adjacent release keeps its lease and its requests, with fields this release ignores.
    for (const adjacent of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1]) {
      expect((await lease(adjacent, { later_field: true })).statusCode).toBe(200);
      headers['X-Regular-Staff-Executor-Protocol'] = String(adjacent);
      expect((await request('PUT', own.id, 'artifacts/report.txt')).statusCode).toBe(204);
    }
    expect((await lease(PROTOCOL_VERSION + 2)).json().error.code).toBe('executor_version_refused');
    headers['X-Regular-Staff-Executor-Protocol'] = String(PROTOCOL_VERSION + 2);
    expect((await request('PUT', own.id, 'artifacts/report.txt')).statusCode).toBe(409);
  } finally {
    await registry.stop({ deadline: performance.now() / 1000 + 5 });
    await registry.settled();
    await app.close();
  }
});

// The local link replaces the Tailscale login with the socket. The real listener, client
// and agent prove the swap end to end; inject has no socket to mark.
test('machine code on the home account reaches executor routes, and only those, over the local link', async () => {
  const database = fixture(),
    path = fixture_path(database);
  const grant = database.write((tx) => replace_credential(tx, ORIGINAL_MAC_MACHINE_ID));
  const registry = new HomeExecutorRegistry(database, new RealClock(), {
    db_path: path,
    changes: new ChangeSignal(),
    media_signal: new AbortController().signal,
  });
  database.read((sql) => registry.load(sql));
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: 'owner@example.com',
    REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: 'https://localhost',
  });
  const previews = createPreviewRoutes();
  const attachment_core = attachment_test_core(database, registry);
  const record_client_events = vi.fn(async () => {});
  const app = await createApp(config, {
    executorRoutes: [
      machine_event_routes(
        { wall_clock: () => Date.now() / 1000, record_client_events },
        { database, config },
      ),
    ],
    database,
    executor: registry,
    previews,
    conversationSystem: attachment_core,
    uploads: new AttachmentUploadService(database, path),
    areas: [
      { prefix: '', routes: previews.routes },
      { prefix: '/api', routes: messages },
      {
        prefix: '/api/conversation',
        routes: createConversationRoutes({
          record: { store: attachment_core.options.store, database },
          core: attachment_core,
        } as never),
      },
      { prefix: '', routes: files },
    ],
  });
  registry.configure(attachment_core, app, undefined);
  await app.ready();
  // Machine code of an earlier version still finds the server.
  const socket_path = earlier_executor_link_socket_path(path);
  const link = await open_executor_links(app.server, path);
  const identity = {
    protocol_version: PROTOCOL_VERSION,
    application_revision: 'a'.repeat(40),
    spool_format_version: 5,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    connection_generation: 0,
  };
  // The machine's server memory proves its identity probe also goes over the local link.
  const server_link = new MachineServerLink(join(dirname(path), 'machine'), socket_path);
  const client = new MachineHttpClient(socket_path, ORIGINAL_MAC_MACHINE_ID, identity, {
    server_link,
  });
  const lease = {
    identity,
    process_id: 1,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
    driver_kinds: ['codex'],
    ticket_previews: true,
  };
  const tickets_root = join(dirname(path), 'machine-tickets');
  const machine_previews = new MachinePreviews(client, tickets_root);
  const application_children = new ChildProcesses();
  const refusal = (url: string, headers: Record<string, string>) =>
    client.sessions.request(
      { loop: 'reads', method: 'POST', path: url, timeout: 10, body: Buffer.from('{}') },
      headers,
      async (response) => {
        const body = JSON.parse(String(await read_bounded(response, 64 * 1024)));
        return `${response.statusCode} ${body.error.message}`;
      },
    );
  try {
    const credential_file = join(dirname(path), 'link-credential.json');
    await expect(client.use_saved_credential(credential_file)).rejects.toThrow(
      'This machine has no saved credential',
    );
    await write_credential(credential_file, grant.credential);
    expect(client.machine_credential).toBeNull();
    await client.use_saved_credential(credential_file);
    expect(client.machine_credential).toBe(grant.credential);
    expect('error' in (await client.lease(lease))).toBe(false);
    await prove_skill_transfer(
      database,
      registry,
      client,
      ORIGINAL_MAC_MACHINE_ID,
      lease,
      join(dirname(path), 'personal-machine'),
    );
    // Failure queries must use the machine identity that the server authenticated, even before a
    // failure.
    const source = (now: number) =>
      database
        .read((sql) => failure_sources(sql, now))
        .find((row) => row.device_id === ORIGINAL_MAC_MACHINE_ID);
    expect(source(Date.now())).toMatchObject({ contact: 'present', supported: true });
    expect(source(Date.now() + 3600_000)).toMatchObject({
      contact: 'not_heard_from',
      supported: true,
    });
    const report = (kind: string) =>
      client.report_failures(
        Buffer.from(
          JSON.stringify({
            version: 1,
            events: [{ kind, at: 1, reason: 'Permission denied', count: 1 }],
          }),
        ),
        new AbortController().signal,
      );
    expect(await report('command_failed')).toBe(200);
    expect(await report('update_failed')).toBe(422);
    expect(record_client_events).toHaveBeenCalledExactlyOnceWith(
      ORIGINAL_MAC_MACHINE_ID,
      'machine',
      [expect.objectContaining({ kind: 'command_failed', count: 1 })],
    );
    // A command run's key read crosses this same route. Its client and route agree on the path,
    // the body and the refusal; the home's checks have their case in the Ticket behavior suite.
    await expect(
      client.command_run_credential({
        attempt_id: 'a_never_sent',
        ticket_id: 't_never_sent',
        name: 'reviewer_api',
        field: null,
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: 'This machine did not receive that command run.',
    });
    // Reuse this authenticated local-link host to prove the Chief's route, the machine's
    // mailbox request, native registration and byte relay together.
    const preview_started = performance.now();
    const endpoint = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
    const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
    const worktree = join(tickets_root, ticket.id, 'worktree');
    mkdirSync(worktree, { recursive: true });
    const child_reference = {
      executor_incarnation: identity.executor_incarnation,
      child_id: '22222222-2222-4222-8222-222222222222',
      conversation_id: 'preview-conversation',
    };
    database.write((tx) =>
      tx.run('INSERT INTO executor_child_assignments VALUES (?,?,?,?,?,?,NULL,NULL)', [
        identity.executor_incarnation,
        child_reference.child_id,
        child_reference.conversation_id,
        'ticket',
        ticket.id,
        Date.now(),
      ]),
    );
    await prove_prompt_input_delivery(endpoint, client, child_reference, dirname(path));
    await app.listen({ port: 0, host: '127.0.0.1' });
    await prove_message_attachment_delivery(
      app,
      database,
      registry,
      attachment_core,
      client,
      lease,
    );

    // The Chief's launch token is the identity that the preview routes admit.
    database.write((tx) => {
      tx.run(
        'INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) ' +
          "VALUES('chief-conversation','codex','/','full',0),('worker-conversation','codex','/','full',0)",
      );
      tx.run("UPDATE tickets SET conversation_id='worker-conversation' WHERE id=?", [ticket.id]);
      tx.run(
        "INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','chief-conversation') " +
          'ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id',
      );
    });
    await prove_file_copies(database, path, client, {
      ticket_id: ticket.id,
      child: child_reference,
      server_url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
    });
    const chief = { authorization: `Bearer ${issue_launch_token(database, 'chief-conversation')}` };
    const chief_call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers: chief, ...(payload ? { payload } : {}) });
    const application = application_children.spawn(
      process.execPath,
      [fileURLToPath(new URL('../previews/testing/application.ts', import.meta.url))],
      { cwd: worktree, stdio: 'pipe' },
    );
    const application_port = (
      JSON.parse(String((await once(application.stdout, 'data'))[0])) as { port: number }
    ).port;
    // The Ticket's own Worker is refused: only the Chief publishes.
    const worker = await app.inject({
      method: 'POST',
      url: '/api/previews/prepare',
      headers: { authorization: `Bearer ${issue_launch_token(database, 'worker-conversation')}` },
      payload: { ticket_id: ticket.id },
    });
    expect(worker.json().error).toMatchObject({
      code: 'agent_forbidden',
      detail: expect.objectContaining({ target_kind: 'panels' }),
    });
    const prepared = (
      await chief_call('POST', '/api/previews/prepare', { ticket_id: ticket.id })
    ).json();
    expect(prepared).toMatchObject({ ticket_id: ticket.id, state: 'prepared' });
    // The home asks the Ticket's machine through its mailbox, and waits for the answer.
    const registering = chief_call('POST', '/api/previews/register', {
      ticket_id: ticket.id,
      port: application_port,
    });
    let command: WireValue<'MailboxCommand'> | undefined;
    for (let after = 0; command === undefined;) {
      const polled = decode_json(
        Buffer.from(await client.poll_commands(after, 5, new AbortController().signal)),
        'MailboxPollReply',
      );
      command = polled.commands.find((item) => item.preview_request != null);
      for (const item of polled.commands) after = Math.max(after, item.command_sequence);
    }
    expect(command.preview_request).toEqual({
      ticket_id: ticket.id,
      generation: prepared.generation,
      port: application_port,
    });
    const answer = await machine_previews.register(command.preview_request!);
    expect(answer).toEqual({ error: null });
    await endpoint.record_outcomes(identity, {
      outcomes: [{ command_id: command.command_id, preview_result: answer }],
    });
    const registered = (await registering).json();
    expect(registered.state).toBe('active');
    expect(registered).not.toHaveProperty('process');
    const browser_port = (app.server.address() as AddressInfo).port;
    const browser_headers = { Host: 'localhost', 'Tailscale-User-Login': 'owner@example.com' };
    const open_page = () =>
      new Promise<string>((resolve, reject) => {
        const call = request(
          {
            host: '127.0.0.1',
            port: browser_port,
            path: String(registered.base_path),
            headers: browser_headers,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.once('end', () => resolve(Buffer.concat(chunks).toString()));
            response.once('error', reject);
          },
        );
        call.once('error', reject);
        call.end();
      });
    expect(await open_page()).toBe('machine preview');
    const browser = new WebSocket(`ws://127.0.0.1:${browser_port}${registered.base_path}`, {
      headers: browser_headers,
    });
    try {
      await once(browser, 'open');
      const echo = once(browser, 'message');
      browser.send('hot reload');
      expect((await echo)[0].toString()).toBe('hot reload');
    } finally {
      browser.terminate();
    }
    // Nobody asked for this cut, so the machine brings the same address back.
    const { entries } = previews.remote as unknown as {
      entries: Map<string, { relay?: { socket: WebSocket } }>;
    };
    entries.get(String(registered.generation))!.relay!.socket.terminate();
    await expect.poll(open_page, { timeout: 5000 }).toBe('machine preview');
    await client.sessions.reset();
    await expect(
      previews.remote.connect({
        ticket_id: ticket.id,
        generation: String(registered.generation),
      } as never),
    ).rejects.toThrow();
    expect(
      (await chief_call('DELETE', `/api/previews?ticket_id=${ticket.id}`)).json(),
    ).toMatchObject({ state: 'ended' });
    await expect(
      previews.remote.connect({
        ticket_id: ticket.id,
        generation: String(registered.generation),
      } as never),
    ).rejects.toThrow();
    console.info(
      'MACHINE_PREVIEW_BOUNDARY',
      JSON.stringify({
        total_ms: performance.now() - preview_started,
        extra_application_listeners: 1,
        browser_sessions: 1,
      }),
    );

    expect(server_link.current()).toMatchObject({ server_url: socket_path });
    expect(server_link.current().server_id).not.toBeNull();
    expect(await refusal('/api/tickets', client.headers)).toBe(
      '403 a machine link serves executor routes only',
    );
    // A raw path keeps its `..` segments: the router matches the files route, not the executor one.
    const raw_status = await new Promise<number | undefined>((resolve, reject) => {
      const raw = request(
        {
          socketPath: socket_path,
          method: 'PUT',
          path: '/files/managers/x/../../../api/executor/lease',
          headers: client.headers,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      raw.once('error', reject);
      raw.end();
    });
    expect(raw_status).toBe(403);
    expect(
      await refusal('/api/executor/lease', {
        ...client.headers,
        'Tailscale-User-Login': 'owner@example.com',
      }),
    ).toBe('403 a machine link does not accept a Tailscale login');
    expect(
      await refusal('/api/executor/lease', {
        ...client.headers,
        'X-Regular-Staff-Executor-Credential': 'x'.repeat(43),
      }),
    ).toBe('403 Executor credential is required or invalid');
    // Over the link of a computer, a correct credential works only for the machine of that link.
    const linked = async (machine_id: string, path: string, leaves = false) => {
      const [home_end, box_end] = duplexPair();
      const accepted = accept_machine_link(app.server, home_end, machine_id);
      const box = new MachineLink(box_end);
      try {
        const sent = request({ path, headers: client.headers, createConnection: () => box.open() });
        if (leaves) sent.on('error', () => {});
        sent.end();
        if (leaves) return void (await delay(200));
        const [response] = (await once(sent, 'response')) as [IncomingMessage];
        const body = JSON.parse(String(await read_bounded(response, 64 * 1024)));
        return `${response.statusCode} ${body.error?.message ?? ''}`;
      } finally {
        accepted.close();
        box.close('The test ended.');
      }
    };
    const own = ORIGINAL_MAC_MACHINE_ID;
    expect(await linked(own, '/api/executor/commands?after=0')).toBe('200 ');
    expect(await linked('another-machine', '/api/executor/commands?after=0')).toBe(
      '403 this link belongs to another machine',
    );
    // A computer that goes to sleep closes its link while it waits for commands.
    const logged = vi.spyOn(console, 'error');
    const { newest } = database.read((sql) =>
      sql.get<{ newest: number }>('SELECT MAX(command_sequence) AS newest FROM executor_commands'),
    )!;
    await linked(own, `/api/executor/commands?after=${newest}&wait=5`, true);
    await delay(200);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    expect(await linked(own, '/api/tickets')).toBe(
      '403 a machine link serves executor routes only',
    );
    // The lease loop opens a fresh connection for each request, so each one checks again.
    chmodSync(dirname(socket_path), 0o750);
    await expect(client.lease(lease)).rejects.toThrow('no group or other access');
    chmodSync(dirname(socket_path), 0o700);
    expect('error' in (await client.lease(lease))).toBe(false);
  } finally {
    await machine_previews.stop();
    application_children.force_kill(performance.now() / 1000 + 5);
    await application_children.settled();
    await previews.stop({ deadline: performance.now() / 1000 + 5 }, Promise.resolve());
    await previews.settled();
    link.close();
    await attachment_core.shutdown({ deadline: performance.now() / 1000 + 5 });
    await client.stop({ deadline: performance.now() / 1000 + 5 });
    await registry.stop({ deadline: performance.now() / 1000 + 5 });
    await registry.settled();
    await app.close();
  }
  expect(existsSync(socket_path)).toBe(false);
}, 30_000);
