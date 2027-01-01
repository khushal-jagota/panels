import { is_setting } from '../core/setting_names.ts';
import { text_message_content } from '../conversation/message_content.ts';
import BetterSqlite3 from 'better-sqlite3';
import { run as run_cli } from '../cli/main.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { JOURNAL_NAME } from '../executor/machine/storage/journal_schema.ts';
/** A real server restart crosses both authenticated transports while one machine process keeps its exact turn. */
import { test, expect, vi } from 'vitest';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { request as http_request } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { PromptDeliveryStarted } from '../conversation/contracts.ts';
import { setTimeout as pause } from 'node:timers/promises';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import {
  NATIVE_CODEX_MODEL,
  start_native_server,
} from '../executor/machine/testing/native_server.ts';
import { executor_link_socket_path } from '../core/http/executor_link.ts';
import { MEMORY_SEARCH_KEY_PATH } from '../executor/service_calls.ts';
import { credential_path, write_credential } from '../executor/credential_file.ts';
import type { PresenceRecord } from '../executor/contracts.ts';
import {
  LEASE_CONTINUITY_SECONDS,
  LEASE_INTERVAL_SECONDS,
  RECONNECT_WINDOW_SECONDS,
} from '../executor/machine/configuration.ts';
import type { JsonObject, ItemBatch, ItemBatchReply } from '../executor/wire.generated.ts';

async function until<T>(read: () => Promise<T>, accepts: (value: T) => boolean): Promise<T> {
  const signal = AbortSignal.timeout(40_000);
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (accepts(value)) return value;
    await pause(50, undefined, { signal });
  }
}

// The two transports prove distinct ingress/connection-recreation boundaries. Both reuse
// the production server composition and the existing real machine-code fixture.
test.each(['socket', 'https'] as const)(
  'machine turn and commands survive a %s server restart',
  async (transport) => {
    const started = performance.now();
    const root = await mkdtemp(join(tmpdir(), 'restart-'));
    const owner = new ChildProcesses();
    const database = join(root, 'home.db');
    const home_leases: PresenceRecord[] = [];
    let target = '';
    let drop_next_write_reply = false;
    let lost_replies = 0;
    const tls_key = join(root, 'key.pem'),
      tls_cert = join(root, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        tls_key,
        '-out',
        tls_cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { stdio: 'ignore' },
    );
    const proxy = createServer(
      { key: await readFile(tls_key), cert: await readFile(tls_cert) },
      (incoming, outgoing) => {
        if (!target) {
          incoming.resume();
          outgoing.writeHead(503).end();
          return;
        }
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('error', (error) => outgoing.destroy(error));
        incoming.on('end', () => {
          const body = Buffer.concat(chunks);
          const drop =
            drop_next_write_reply &&
            incoming.url?.includes('/items') &&
            body.includes('Filed despite lost reply');
          if (drop) drop_next_write_reply = false;
          const request = http_request(
            new URL(incoming.url!, target),
            {
              method: incoming.method,
              headers: { ...incoming.headers, 'tailscale-user-login': 'restart@example.invalid' },
            },
            (response) => {
              if (incoming.url === '/api/executor/lease' && response.statusCode === 200)
                home_leases.push(server!.endpoint.presence.record()!);
              if (drop) {
                expect(response.statusCode).toBe(200);
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.once('end', () => {
                  const request_body = JSON.parse(body.toString()) as ItemBatch;
                  const submission = request_body.items.find((item) =>
                    JSON.stringify(item).includes('Filed despite lost reply'),
                  )!.envelope.submission_id;
                  const receipt_body = JSON.parse(
                    Buffer.concat(chunks).toString(),
                  ) as ItemBatchReply;
                  expect(
                    receipt_body.receipts.find((receipt) => receipt.submission_id === submission),
                  ).toMatchObject({ disposition: 'accepted' });
                  lost_replies++;
                  outgoing.destroy();
                });
              } else {
                outgoing.writeHead(response.statusCode!, response.headers);
                response.pipe(outgoing);
              }
            },
          );
          request.on('error', (error) => outgoing.destroy(error));
          outgoing.on('close', () => request.destroy());
          request.end(body);
        });
      },
    );
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const address = proxy.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `https://127.0.0.1:${address.port}`;
    for (const [key, value] of Object.entries({
      REGULAR_STAFF_DB_PATH: database,
      REGULAR_STAFF_PORT: '0',
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DISPATCH_ENABLED: 'false',
      REGULAR_STAFF_LOGS_DIR: join(root, 'logs'),
      REGULAR_STAFF_BACKUP_DIR: join(root, 'backups'),
      REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
      REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(root, 'control.sock'),
      REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
      REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: 'restart@example.invalid',
      REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: origin,
    }))
      vi.stubEnv(key, value);
    let server: Awaited<ReturnType<typeof start_native_server>> | undefined;
    let peer: ReturnType<ChildProcesses['spawn']> | undefined;
    let peer_error = '';
    let serial = 0;
    const pending = new Map<
      number,
      { resolve(value: JsonObject): void; reject(error: Error): void }
    >();
    let ready!: () => void;
    const readiness = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const command = (operation: string, values: JsonObject = {}): Promise<JsonObject> => {
      const id = ++serial;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        peer!.stdin!.write(JSON.stringify({ id, operation, ...values }) + '\n');
      });
    };
    try {
      server = await start_native_server();
      target = server.address;
      const credential = server.credential;
      const state_root = join(root, 'machine');
      await write_credential(credential_path(state_root), credential);
      const home = join(root, 'provider-home');
      await mkdir(join(home, 'skills'), { recursive: true });
      const environment = { ...process.env, HOME: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home };
      for (const name of Object.keys(environment))
        if (is_setting(name)) delete environment[name as keyof typeof environment];
      const input = join(root, 'machine.json');
      await writeFile(
        input,
        JSON.stringify({
          origin: transport === 'socket' ? executor_link_socket_path(database) : origin,
          fixture_origin: origin,
          allocated_port: address.port,
          ca_path: tls_cert,
          fixture_root: root,
          fixture_database_path: database,
          root: state_root,
          revision: 'restart-proof',
          observe_leases: true,
          catalog_model: NATIVE_CODEX_MODEL,
          environment,
        }),
      );
      peer = owner.spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../executor/machine/testing/end_to_end.ts', import.meta.url)),
          input,
        ],
        { env: environment, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      peer.stderr!.on('data', (chunk) => {
        peer_error += String(chunk);
      });
      peer.once('exit', (code) => {
        for (const waiter of pending.values())
          waiter.reject(new Error(`Machine exited ${code}: ${peer_error}`));
        pending.clear();
      });
      const lines = createInterface({ input: peer.stdout! });
      lines.on('line', (line) => {
        const response = JSON.parse(line) as {
          ready?: boolean;
          id: number;
          result: JsonObject;
          error?: string;
        };
        if (response.ready) ready();
        else {
          const waiter = pending.get(response.id);
          pending.delete(response.id);
          if (response.error) waiter?.reject(new Error(response.error));
          else waiter?.resolve(response.result);
        }
      });
      await Promise.race([
        readiness,
        pause(35_000, undefined, { ref: false }).then(() => {
          throw new Error(`Machine startup timeout: ${peer_error}`);
        }),
      ]);
      await server.wait_for_presence();
      const turn = await server.create_turn('codex');
      const before = await until(
        () => command('state'),
        (value) => (value.calls as JsonObject).prompts === 1,
      );
      const original_child = (before.children as JsonObject[])[0]!.reference;
      const original_turn = before.turn;
      const copy_size = () =>
        stat(join(state_root, 'connections-copy', 'copy')).then(
          ({ size }) => size,
          () => 0,
        );
      const without_accounts = await until(copy_size, (size) => size > 0);
      // This account signs in on the home only, so its actions wait for the home.
      server.context.database.write((tx) =>
        tx.run(
          "INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at) VALUES('garden','garden','Garden','garden','api_key','changes','active',1,1)",
        ),
      );
      const list = () =>
        command('ipc', { kind: 'read', payload: { path: '/api/connections', params: {} } });
      await until(copy_size, (size) => size > without_accounts);
      await server.stop();
      server = undefined;
      target = '';
      const stopped_at = performance.now();
      const previous_lease = home_leases.at(-1);
      const resumed_index = home_leases.length;
      let read_finished = false,
        write_finished = false;
      const read = command('ipc', {
        kind: 'read',
        payload: { path: `/api/tickets/${turn.ticket_id}/worker-self`, params: {} },
      }).then((value) => {
        read_finished = true;
        return value;
      });
      void read.catch(() => {});
      // Queue at 10 s so the retry at 41 s can reach the home before backoff adds another 32 s.
      if (transport === 'https') await pause(10_000);
      const write = command('ipc', {
        kind: 'write',
        payload: {
          operation: 'cli.request',
          arguments: {
            method: 'POST',
            path: `/api/tickets/${turn.ticket_id}/propose`,
            body: { body: 'Filed during restart' },
          },
        },
      }).then((value) => {
        write_finished = true;
        return value;
      });
      void write.catch(() => {});
      await command('emit', { kind: 'tool', native_id: 'offline-tool' });
      await command('emit', {
        kind: 'progress',
        native_id: 'offline-tool',
        detail: 'offline progress',
      });
      await command('emit', { kind: 'completed', text: 'plain answer' });
      let failed_deliveries = 0;
      if (transport === 'https') {
        expect(LEASE_CONTINUITY_SECONDS).toBe(25);
        expect(RECONNECT_WINDOW_SECONDS).toBe(30);
        expect(LEASE_INTERVAL_SECONDS).toBe(10);
        await pause(Math.max(0, stopped_at + 32_000 - performance.now()));
        failed_deliveries = peer_error.match(/Outbox delivery failed/g)?.length ?? 0;
        expect(failed_deliveries).toBeGreaterThanOrEqual(2);
      } else await vi.waitFor(() => expect(peer_error).toContain('Outbox delivery failed'));
      // Risk: a service action that waits like another write runs again after a broken link.
      const service_call = (account = 'nobody') =>
        command('ipc', {
          kind: 'write',
          payload: {
            operation: 'service.call',
            arguments: {
              path: '/api/connections/run',
              body: { account, tool: null, input: {} },
            },
          },
        });
      const nobody = {
        error: { message: expect.stringContaining('Nothing is connected as nobody') },
      };
      expect((await service_call()).result).toMatchObject(nobody);
      expect((await list()).result).toMatchObject({ accounts: [{ account_id: 'garden' }] });
      // Risk: an agent that waits is not told, or is told once for each try.
      for (const _try of [1, 2])
        expect((await service_call('garden')).result).toMatchObject({
          state: 'failed',
          code: 'waits_for_home',
        });
      const offline_seconds = (performance.now() - stopped_at) / 1000;
      expect(read_finished).toBe(false);
      expect(write_finished).toBe(false);
      const offline = await command('state');
      expect((offline.children as JsonObject[])[0]!.reference).toEqual(original_child);
      expect(offline.turn).toEqual(original_turn);
      expect((offline.calls as JsonObject).stops).toBe(0);
      const offline_events = (offline.pending as JsonObject[]).filter(
        (item) => item.kind === 'backend_event',
      );
      expect(offline_events.map((item) => (item.payload as JsonObject).method)).toEqual([
        'tool_call_started',
        'tool_call_progress',
        'agent_message_completed',
      ]);

      // Risk: an agent sleeps for ever, because the User disconnected the account that it waits for.
      const stopped_home = new BetterSqlite3(database);
      stopped_home.prepare("DELETE FROM connection_accounts WHERE account_id='garden'").run();
      stopped_home.close();
      // Delivery and lease recovery run independently. A local copy can answer before the lease returns.
      const attempts = (state: JsonObject) =>
        state.lease_attempts as {
          start_ms: number;
          accepted: boolean;
          contact_ms: number;
        }[];
      const offline_count = attempts(offline).length;
      server = await start_native_server(credential);
      target = server.address;
      const [read_result, write_result] = await Promise.all([read, write]);
      const history = await until(
        async () => attempts(await command('state')),
        (rows) => rows.slice(offline_count).some((row) => row.accepted),
      );
      if (transport === 'https') {
        const index = history.findIndex((row, i) => i >= offline_count && row.accepted);
        const failed = history[index - 1]!;
        const resumed = history[index]!;
        expect(failed.accepted).toBe(false);
        const failures = history.slice(0, index).filter((row) => !row.accepted);
        expect(
          failures.some((row, i) => i > 0 && row.start_ms - failures[i - 1]!.start_ms < 1000),
        ).toBe(true);
        const retry_ms = resumed.start_ms - failed.start_ms;
        expect(retry_ms).toBeGreaterThanOrEqual(LEASE_INTERVAL_SECONDS * 1000 - 100);
        expect(resumed.contact_ms).toBe(failed.contact_ms);
        const first = home_leases[resumed_index]!;
        expect(first.executor_incarnation).toBe(previous_lease!.executor_incarnation);
        expect(first.last_lease_at_ms! - previous_lease!.last_lease_at_ms!).toBeGreaterThan(
          LEASE_CONTINUITY_SECONDS * 1000,
        );
        expect(first.continuous_since_ms).toBe(first.last_lease_at_ms);
        console.log({
          retry_ms,
          failed_deliveries,
          failed_leases: failures.length,
        });
      }
      expect(read_result.error).toBeNull();
      expect((read_result.result as JsonObject).id).toBe(turn.ticket_id);
      expect(write_result.error).toBeNull();
      expect(write_result.unconfirmed ?? null).toBeNull();
      const account = 'missing-after-restart';
      const home_call = vi.spyOn(server.endpoint, 'service_call');
      const lookup = await service_call(account);
      expect(home_call).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          path: '/api/connections/run',
          body: expect.objectContaining({ account }),
        }),
      );
      expect(lookup.result).toMatchObject({
        error: { message: expect.stringContaining(`Nothing is connected as ${account}`) },
      });
      expect(home_call).toHaveResolvedWith(lookup.result);
      home_call.mockRestore();
      // Risk: the machine or the home keeps the key of the search service in its record of commands.
      const search_key = 'invented-search-key-of-a-garden';
      const refused = await command('ipc', {
        kind: 'write',
        payload: {
          operation: 'service.call',
          arguments: {
            path: MEMORY_SEARCH_KEY_PATH,
            body: { service: 'voyage', key: search_key },
          },
        },
      });
      // This home has no memory, so it gets the key and does not know the route.
      expect(refused.result).toMatchObject({ error: { code: 'http_error' } });
      const files_with = async (words: string) => {
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        const found = await Promise.all(
          entries
            .filter((entry) => entry.isFile())
            .map(async (entry) => {
              const path = join(entry.parentPath, entry.name);
              return (await readFile(path).catch(() => Buffer.alloc(0))).includes(words)
                ? [path]
                : [];
            }),
        );
        return found.flat();
      };
      expect(await files_with('Filed during restart')).not.toEqual([]);
      expect(await files_with(search_key)).toEqual([]);
      const wakes = async () =>
        server!.context.database.read((sql) =>
          sql.all<{ payload: string }>(
            "SELECT payload FROM conversation_events WHERE payload LIKE '%The home of Regular Staff is back%'",
          ),
        );
      const told = await until(wakes, (told) => told.length > 0);
      expect(told).toHaveLength(1);
      expect(told[0]!.payload).toContain('waited for it with a service');
      // Risk: a paused home reads as an action that can have happened. The copy answers in its place.
      const pause_admission = server.context.write_admission;
      const generation = pause_admission.close('update', 'writes_closed');
      expect((await service_call()).result).toMatchObject(nobody);
      pause_admission.reopen_if_current(generation);
      const revision = () =>
        server!.context.database.read(
          (sql) =>
            sql.get<{ revision: number }>(
              'SELECT proposal_id AS revision FROM tickets WHERE id=?',
              [turn.ticket_id],
            )!.revision,
        );
      expect(revision()).toBe(1);
      if (transport === 'https') {
        drop_next_write_reply = true;
        const lost = await command('ipc', {
          kind: 'write',
          payload: {
            operation: 'cli.request',
            arguments: {
              method: 'POST',
              path: `/api/tickets/${turn.ticket_id}/propose`,
              body: { body: 'Filed despite lost reply' },
            },
          },
        });
        expect(lost.error).toBeNull();
        expect(lost.unconfirmed ?? null).toBeNull();
        expect(lost_replies).toBe(1);
      }
      expect(revision()).toBe(transport === 'https' ? 2 : 1);
      await command('emit', { kind: 'tool_finished', native_id: 'offline-tool' });
      await command('emit', { kind: 'end' });
      const events = await server.turn_result(turn.conversation_id);
      const kinds = events.map((event) => event.payload.kind);
      expect(
        kinds.filter((kind) => ['tool_call_started', 'agent_message', 'turn_ended'].includes(kind)),
      ).toEqual(['tool_call_started', 'agent_message', 'turn_ended']);
      const after = await until(
        () => command('state'),
        (state) =>
          offline_events.every((item) =>
            (state.receipts as JsonObject[]).some(
              (receipt) =>
                receipt.submission_id === item.submission_id && receipt.disposition === 'accepted',
            ),
          ),
      );
      expect((after.children as JsonObject[])[0]!.reference).toEqual(original_child);
      expect((after.calls as JsonObject).starts).toBe(1);
      expect((after.calls as JsonObject).prompts).toBe(1);
      expect((after.calls as JsonObject).stops).toBe(0);
      // Reuse the socket host to inspect a real cancel after machine compaction and home reopen.
      if (transport === 'socket') {
        const cancellation_started = performance.now();
        const cancelled = await server.create_turn('codex');
        const turn_number = server.core.runtime_turn(cancelled.conversation_id)!.token.turn_number;
        const child = server.core.conversation_state(
          cancelled.conversation_id,
        )!.retained_child_reference!;
        const route = `/api/conversation/conversations/${cancelled.conversation_id}`;
        const owner_headers = { 'tailscale-user-login': 'restart@example.invalid' };
        const interrupt = await fetch(server.address + route + '/interrupt', {
          method: 'POST',
          headers: owner_headers,
          signal: AbortSignal.timeout(10_000),
        });
        expect(interrupt.status, await interrupt.text()).toBe(204);
        const diagnostic = async () => {
          const response = await fetch(server!.address + route + '/cancellations', {
            headers: owner_headers,
            signal: AbortSignal.timeout(10_000),
          });
          expect(response.status).toBe(200);
          return (await response.json()).cancellations[0];
        };
        const record = await until(diagnostic, (attempt) => attempt?.outcome === 'succeeded');
        expect(record).toMatchObject({
          reason: 'explicit_interrupt',
          principal_kind: 'owner',
          principal_id: 'owner',
          child_id: child.child_id,
          executor_incarnation: child.executor_incarnation,
          turn_number,
          command_id: expect.any(String),
        });
        const journal = new BetterSqlite3(join(state_root, 'spool', JOURNAL_NAME), {
          readonly: true,
        });
        try {
          const bytes = journal
            .prepare('SELECT length(mailbox_command_json) FROM commands WHERE command_id=?')
            .pluck();
          await until(
            async () => bytes.get(record.command_id),
            (length) => length === 0,
          );
        } finally {
          journal.close();
        }
        await command('emit', { kind: 'end' });
        await server.stop();
        server = await start_native_server(credential);
        target = server.address;
        expect(await diagnostic()).toEqual(record);

        server.context.database.write((tx) => {
          tx.run(
            "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('diagnostic-chief','codex','/','full',0)",
          );
          tx.run(
            "INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','diagnostic-chief') ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id",
          );
        });
        const chief = launch_headers(server.context.database, 'diagnostic-chief');
        const cli = await run_cli(['conversation', 'cancellations', cancelled.conversation_id], {
          REGULAR_STAFF_SERVER_URL: server.address,
          REGULAR_STAFF_LAUNCH_TOKEN: chief.authorization.slice('Bearer '.length),
        });
        expect(cli.exit_code, cli.stderr).toBe(0);
        expect(cli.stdout).toContain(
          `turn ${turn_number}  cancel  succeeded  explicit_interrupt  owner/owner`,
        );
        expect(cli.stdout).toContain(`command ${record.command_id}`);
        const forbidden = await fetch(server.address + route + '/cancellations', {
          headers: launch_headers(server.context.database, cancelled.conversation_id),
          signal: AbortSignal.timeout(10_000),
        });
        expect((await forbidden.json()).error.code).toBe('agent_forbidden');

        const failed = await server.create_turn(
          'codex',
          text_message_content('[CASE:lost-cancel-result]'),
        );
        const failed_route = `/api/conversation/conversations/${failed.conversation_id}`;
        const failed_turn = server.core.runtime_turn(failed.conversation_id)!.token;
        const request_options = { headers: owner_headers, signal: AbortSignal.timeout(10_000) };
        const interrupted = await fetch(server.address + failed_route + '/interrupt', {
          ...request_options,
          method: 'POST',
        });
        expect(interrupted.status, await interrupted.text()).toBe(204);
        const attempts = await until(
          async () => {
            const response = await fetch(
              server!.address + failed_route + '/cancellations',
              request_options,
            );
            expect(response.status).toBe(200);
            return (await response.json()).cancellations as JsonObject[];
          },
          (rows) =>
            rows.some(
              (row) => row.reason === 'failed_cancel_cleanup' && row.outcome === 'succeeded',
            ),
        );
        expect(attempts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              reason: 'failed_cancel_cleanup',
              subsystem: 'executor',
              turn_number: failed_turn.turn_number,
              outcome: 'succeeded',
            }),
            expect.objectContaining({
              reason: 'explicit_interrupt',
              principal_id: 'owner',
              turn_number: failed_turn.turn_number,
              outcome: 'uncertain',
            }),
          ]),
        );
        // The kill of one agent cannot be sent. Only its Ticket waits, the home shows it, and the
        // same stop gets its answer when the kill goes out, also after a restart of the home.
        const blocked = await server.create_turn('codex');
        const working = await server.create_turn('codex');
        const listed = () => server!.endpoint.health_payload().cleanup_uncertainties;
        const held = () => server!.endpoint.runs.owns_conversation(blocked.conversation_id);
        const row = {
          ticket_id: blocked.ticket_id,
          conversation_id: blocked.conversation_id,
          reason: 'Worker stop deadline expired',
        };
        const lists = (rows: unknown[]) =>
          until(
            async () => {
              await command('lease');
              return listed();
            },
            (value) => isDeepStrictEqual(value, rows),
          );
        await command('emit', { kind: 'session', conversation_id: blocked.conversation_id });
        await command('configure', { ignored_stops: [blocked.conversation_id] });
        const killing = server.core.kill(blocked.conversation_id);
        void killing.catch(() => {});
        await lists([row]);
        await server.stop();
        server = await start_native_server(credential);
        target = server.address;
        await server.wait_for_presence();
        const during = await command('state');
        expect(held()).toBe(true);
        expect(during.identity).toEqual(before.identity);
        expect(during.admission_stopped).toBe(false);
        expect(server.core.runtime_turn(working.conversation_id)).toBeTruthy();
        await command('configure', { ignored_stops: [] });
        await lists([]);
        await until(
          async () => held(),
          (value) => !value,
        );
        const send = () =>
          server!.core.send(blocked.conversation_id, text_message_content('Again'), {
            sender_label: 'owner',
          });
        // The next start fails too, and its process does not take the kill. The User reads why.
        // When the kill is sent, the next message starts an agent.
        const faults = [blocked.conversation_id];
        await command('configure', { failed_starts: faults, ignored_stops: faults });
        expect(await send()).toMatchObject({ refusal_reason: 'backend_did_not_start' });
        const saved = server.context.database.read((sql) =>
          sql.all('SELECT * FROM conversation_events WHERE conversation_id=?', [
            blocked.conversation_id,
          ]),
        );
        expect(JSON.stringify(saved)).toContain('No session');
        expect(held()).toBe(true);
        await command('configure', { failed_starts: [], ignored_stops: [] });
        await until(
          async () => held(),
          (value) => !value,
        );
        const again = await send();
        expect(again, JSON.stringify(again)).toBeInstanceOf(PromptDeliveryStarted);
        console.log(
          JSON.stringify({
            cancellation_seconds: (performance.now() - cancellation_started) / 1000,
          }),
        );
      }
      console.log(
        JSON.stringify({
          transport,
          offline_seconds,
          elapsed_seconds: (performance.now() - started) / 1000,
          original_child,
          original_turn,
          lost_replies,
        }),
      );
      await command('stop');
      lines.close();
    } finally {
      await server?.stop();
      owner.force_kill(performance.now() / 1000 + 20);
      await owner.settled();
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  180_000,
);
