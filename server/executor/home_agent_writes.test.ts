import { run_schedule_command } from '../schedules/cli.ts';
import { save, list_schedules } from '../schedules/data.ts';
import { setup as core_setup } from '../tests/conversation_core_fixture.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { send as cli_send } from '../cli/http.ts';
import { parse } from '../cli/parser.ts';
import { create_commands } from '../cli/commands.ts';
import { parse_numeric_json } from '../core/http/numeric_json.ts';
import { AgentGateway } from './machine/ipc/gateway.ts';
import { GatewayOutbox } from './machine/ipc/outbox.ts';
import { OutboxStore } from './machine/storage/outbox.ts';
import { stored_payload } from './machine/storage/delivery.ts';
import { decode_json, encode_bounded } from './protocol.ts';
import type { MachineRunningChild } from './machine/runner/contracts.ts';
import type { GatewayOptions } from './machine/ipc/contracts.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
import Fastify, { type FastifyInstance } from 'fastify';
import { expect, test, vi } from 'vitest';
import { create, fixture } from '../tests/ticket_fixture.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { install_request_lifetime } from '../core/http/lifetime.ts';
import { requestContext } from '../core/authority/identity.ts';
import { OWNER, type Principal } from '../core/contracts.ts';
import {
  HOME_MACHINE_ID,
  ORIGINAL_MAC_MACHINE_ID,
  type ExecutorIdentity,
} from '../execution_identity.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { InboxStore } from './data/inbox.ts';
import { revoke_agents } from './data/agent_revocation.ts';
import { MAX_PENDING_AGENT_MESSAGES } from '../message_delivery/configuration.ts';
import { repeated_agent_receipt } from '../message_delivery/data/agent_receipts.ts';
import { require_room_for_agent_message } from '../message_delivery/data/messages.ts';
import { MachineInbox } from './home_inbox.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MachinePresenceService } from './home_presence.ts';
import { MachineRuns } from './home_runs.ts';
import { filed_card } from '../tickets/data/filed_texts.ts';
import { AgentWrites, agent_request_context, agent_response_json } from './home_agent_writes.ts';
import { MAX_ENVELOPE_BYTES } from './configuration.ts';
import type { FileStaging } from './home_files.ts';
import type { JsonObject, QueuedEnvelope } from './wire.generated.ts';

const identity: ExecutorIdentity = {
  executor_incarnation: '11111111-1111-4111-8111-111111111111',
  application_revision: 'test',
  protocol_version: PROTOCOL_VERSION,
  spool_format_version: 5,
  connection_generation: 0,
};
function world(owner: { kind: string; id: string }, machine_id = ORIGINAL_MAC_MACHINE_ID) {
  const database = fixture();
  if (owner.kind === 'ticket') owner = { kind: 'ticket', id: create(database).id };
  const child = {
    executor_incarnation: identity.executor_incarnation,
    child_id: `${owner.kind}-child`,
    conversation_id: `${owner.kind}-conversation`,
  };
  database.write((tx) => {
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [identity.executor_incarnation, machine_id],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      machine_id,
      identity.executor_incarnation,
    ]);
    tx.run(
      'INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,?,?,?,?,0)',
      [child.executor_incarnation, child.child_id, child.conversation_id, owner.kind, owner.id],
    );
    if (owner.kind === 'manager') {
      tx.run(
        "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES (?,'Manager','project_vylo','codex','sample-primary',0,0)",
        [owner.id],
      );
      tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [
        `manager_${owner.id}`,
        child.conversation_id,
      ]);
    }
  });
  const store = new InboxStore(database, { machine_id } as FileStaging);
  const writes = new AgentWrites(
    store,
    buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' })),
    {
      authority: () => owner as Principal,
      validate_stop() {},
      async accept_stop_receipt() {},
    },
  );
  const envelope = (sequence: number, operation: string, args: JsonObject): QueuedEnvelope => ({
    conversation_id: child.conversation_id,
    kind: 'cli_write',
    payload: { child, operation, arguments: args, turn: null },
    sender_id: 'sender',
    sequence,
    submission_id: `submission-${sequence}`,
    file_dependencies: [],
  });
  const send = (item: QueuedEnvelope) => writes.accept(item, identity);
  return { database, child, owner, writes, envelope, send };
}

test('an agent request runs its route once as the child and keeps that one receipt', async () => {
  const { child, writes, send, ...made } = world({ kind: 'manager', id: 'm_one' });
  const envelope = (sequence: number, args: JsonObject) =>
    made.envelope(sequence, 'cli.request', args);
  const database = made.database;
  const seen: unknown[] = [];
  let answer: { status: number; body: unknown } = { status: 200, body: { ok: true } };
  const app = Fastify();
  const scope = install_request_lifetime(app);
  let route_release: Promise<void> | undefined;
  let route_started: (() => void) | undefined;
  app.post('/api/probe', async (request, reply) => {
    seen.push({
      context: requestContext(request),
      query: request.query,
      body: request.body,
    });
    route_started?.();
    await route_release;
    return reply.code(answer.status).send(answer.body);
  });
  await app.ready();
  writes.app = app;
  const probe = { method: 'POST', path: '/api/probe?scope=all', body: { name: 'café' } };
  try {
    const first = envelope(1, probe);
    const accepted = await send(first);
    expect(accepted).toMatchObject({ disposition: 'accepted', result: { ok: true } });
    expect(seen).toEqual([
      {
        context: {
          principal: { kind: 'manager', id: 'm_one' },
          conversationId: child.conversation_id,
        },
        query: { scope: 'all' },
        body: { name: 'café' },
      },
    ]);
    expect(await send(first)).toEqual(accepted);
    expect(seen).toHaveLength(1);

    const refusal = { error: { code: 'agent_forbidden', message: 'Not yours', detail: {} } };
    answer = { status: 403, body: refusal };
    expect(await send(envelope(2, probe))).toMatchObject({
      disposition: 'refused',
      result: refusal,
    });
    answer = { status: 404, body: { detail: 'Not Found' } };
    expect(await send(envelope(3, probe))).toMatchObject({
      disposition: 'refused',
      result: {
        error: { code: 'http_error', message: 'HTTP 404', detail: { detail: 'Not Found' } },
      },
    });

    // Risk: the home judges a newer command as a Ticket change, and its refusal says nothing
    // that the agent can use.
    expect(await send(made.envelope(4, 'newer.command', { method: 'POST' }))).toMatchObject({
      disposition: 'refused',
      result: { error: { code: 'validation', message: expect.stringContaining('Update Home') } },
    });

    // The home loses the answer after it reserved the position: nothing runs the route again.
    const lost = envelope(5, probe);
    writes.app = {
      inject: () => Promise.reject(new Error('home stopped')),
    } as unknown as FastifyInstance;
    await expect(send(lost)).rejects.toThrow('home stopped');
    writes.app = app;
    const uncertain = await send(lost);
    expect(uncertain).toMatchObject({
      disposition: 'uncertain',
      result: { error: { code: 'uncertain' } },
    });
    expect(seen).toHaveLength(3);

    // Risk: an answer that no machine can take comes again and holds up the chat behind it.
    answer = { status: 200, body: { text: 'x'.repeat(MAX_ENVELOPE_BYTES) } };
    const inbox = new MachineInbox(writes.store, writes.clock, writes.runs);
    inbox.agent_writes.app = app;
    const large = {
      sender_id: 'sender',
      items: [{ envelope: envelope(6, probe), sender_refusal: null }],
    };
    for (let sent = 0; sent < 2; sent++)
      expect(await inbox.accept_batch(child.conversation_id, large, identity)).toMatchObject({
        receipts: [{ disposition: 'accepted', result: { error: { code: 'answer_too_large' } } }],
        stop: null,
      });
    expect(seen).toHaveLength(4);

    // A nested relay continues admitted work after the external HTTP door seals.
    // It stays in the same scope until the real handler completes.
    scope.seal();
    expect((await app.inject({ method: 'POST', url: '/api/probe', payload: {} })).statusCode).toBe(
      503,
    );
    let release!: () => void;
    route_release = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      route_started = resolve;
    });
    answer = { status: 200, body: { continued: true } };
    const continuation = send(envelope(7, probe));
    await started;
    let settled = false;
    const settlement = scope.settled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    expect(await continuation).toMatchObject({
      disposition: 'accepted',
      result: { continued: true },
    });
    await settlement;
    expect(settled).toBe(true);

    // A child whose assignment closed cannot act for its former principal.
    database.write((tx) =>
      tx.run('UPDATE executor_child_assignments SET closed_at_ms=1 WHERE child_id=?', [
        child.child_id,
      ]),
    );
    await expect(send(envelope(8, probe))).rejects.toMatchObject({ code: 'agent_forbidden' });
    expect(seen).toHaveLength(5);
  } finally {
    await app.close();
  }
  expect(agent_request_context({ kind: 'conversation', id: 'c_one' }, 'c_one')).toEqual({
    principal: { kind: 'unidentified', id: 'unidentified' },
    conversationId: null,
  });
  const file = { 'content-type': 'application/json', 'content-disposition': 'inline' };
  expect(agent_response_json(200, '{"a":1}', file)).toEqual({ text: '{"a":1}' });
  expect(agent_response_json(200, '42', { 'content-type': 'text/markdown' })).toEqual({
    text: '42',
  });
  const move = { moved: true, error: null };
  expect(
    agent_response_json(200, JSON.stringify(move), { 'content-type': 'application/json' }),
  ).toEqual(move);
});

// Risk: A generic conversation's child, which has no Regular Staff identity, makes the canonical writes
// that the HTTP door refuses a local generic agent.
test('a generic conversation child makes only the writes of an agent without an identity', async () => {
  const { envelope, send } = world({ kind: 'conversation', id: 'conversation-conversation' });
  await expect(
    send(envelope(1, 'ticket.create', { body: { title: 'New', brief: 'Brief' } })),
  ).rejects.toMatchObject({ code: 'agent_forbidden' });
  await expect(
    send(
      envelope(2, 'message.send', {
        body: { target: { kind: 'owner', id: 'owner' }, message: 'Hello' },
      }),
    ),
  ).rejects.toMatchObject({ code: 'agent_forbidden' });
});

// A route that exceeds the old 15-second observation limit must not have HTTP retries expose its
// unfinished receipt as terminal.
test('a slow relayed write retains its receipt through retries and shutdown', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { writes, envelope, send } = world({ kind: 'manager', id: 'm_one' });
    const inbox = new MachineInbox(writes.store, writes.clock, writes.runs);
    let finish!: (response: unknown) => void;
    const inject = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    inbox.agent_writes.app = { inject } as unknown as FastifyInstance;
    const item = envelope(1, 'cli.request', { method: 'POST', path: '/api/probe', body: null });
    const batch = { sender_id: item.sender_id, items: [{ envelope: item, sender_refusal: null }] };
    const answering = inbox.accept_batch(item.conversation_id, batch, identity);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await answering).toMatchObject({ receipts: [], stop: { reason: 'retry_later' } });
    // A second HTTP request waits for the original producer instead of returning its
    // provisional uncertain receipt. Later items remain behind that producer as well.
    const retrying = inbox.accept_batch(item.conversation_id, batch, identity);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await retrying).toMatchObject({ receipts: [], stop: { reason: 'retry_later' } });
    expect(inject).toHaveBeenCalledTimes(1);
    let settled = false;
    void inbox.settled().then(() => {
      settled = true;
    });
    const stopping = inbox.stop({ deadline: performance.now() / 1000 });
    const observed_stop = expect(stopping).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    await observed_stop;
    expect(settled).toBe(false);
    finish({
      statusCode: 200,
      body: '{"applied":true}',
      headers: { 'content-type': 'application/json' },
    });
    await inbox.settled();
    expect(settled).toBe(true);
    expect(await send(item)).toMatchObject({ disposition: 'accepted', result: { applied: true } });
    expect(inject).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

// Risk: a Manager is reset while its machine is away. When the machine returns, the writes that
// the old child held reach every route as that Manager. A local agent's token is revoked at the
// reset; the relayed child must lose its authority the same way. A Worker whose Ticket was deleted
// before its process ended loses it too, and its late items must not hold the queue of its machine.
test("a reset Manager's old child can no longer act for it", async () => {
  const { database, writes, envelope, send } = world({ kind: 'manager', id: 'm_one' });
  const seen: unknown[] = [];
  const app = Fastify();
  app.post('/api/probe', async (request) => {
    seen.push(requestContext(request));
    return { ok: true };
  });
  await app.ready();
  writes.app = app;
  try {
    database.write((tx) =>
      tx.run("UPDATE agents SET conversation_id='manager-successor' WHERE agent_key=?", [
        'manager_m_one',
      ]),
    );
    await expect(
      send(envelope(1, 'cli.request', { method: 'POST', path: '/api/probe', body: {} })),
    ).rejects.toMatchObject({ code: 'agent_forbidden' });
    await expect(
      send(envelope(2, 'ticket.create', { body: { title: 'From the old child' } })),
    ).rejects.toMatchObject({ code: 'agent_forbidden' });
    expect(seen).toEqual([]);

    const deleted = world({ kind: 'ticket', id: '' });
    deleted.writes.app = app;
    deleted.database.write((tx) =>
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [
        deleted.child.conversation_id,
        deleted.owner.id,
      ]),
    );
    const request = { method: 'POST', path: '/api/probe', body: {} };
    const early = await deleted.send(deleted.envelope(1, 'cli.request', request));
    expect(early.disposition).toBe('accepted');
    expect(seen.splice(0)).toHaveLength(1);
    deleted.database.write((tx) =>
      revoke_agents(
        tx,
        { kind: 'ticket', id: deleted.owner.id, conversation_id: deleted.child.conversation_id },
        1,
      ),
    );
    // The real rights check, because the fixture lets every child act.
    const mailbox = new SqliteCommandMailbox(deleted.database, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    });
    const presence = new MachinePresenceService(deleted.database, mailbox, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      changes: new ChangeSignal(),
    });
    const runs = new MachineRuns(deleted.database, presence, mailbox);
    const inbox = new MachineInbox(deleted.writes.store, deleted.writes.clock, runs);
    const event = (sequence: number, method: string, args: JsonObject): QueuedEnvelope => ({
      ...deleted.envelope(sequence, '', {}),
      kind: 'backend_event',
      payload: { child: deleted.child, turn: null, method, arguments: args },
    });
    const late = [
      event(2, 'agent_turn_started', { reason: 'Task done' }),
      event(3, 'backend_stream_ended', {}),
      deleted.envelope(4, 'cli.request', request),
      deleted.envelope(5, 'ticket.propose', { body: { value: 'Late.' } }),
      deleted.envelope(6, 'message.send', {
        body: { target: { kind: 'owner', id: 'owner' }, message: 'Late.' },
      }),
    ];
    // The machine sends plain events together and each request alone.
    for (const envelopes of [late.slice(0, 2), ...late.slice(2).map((item) => [item])]) {
      const reply = await inbox.accept_batch(
        deleted.child.conversation_id,
        {
          sender_id: 'sender',
          items: envelopes.map((envelope) => ({ envelope, sender_refusal: null })),
        },
        identity,
      );
      expect(reply.stop).toBeNull();
      expect(reply.receipts).toMatchObject(
        envelopes.map(() => ({
          disposition: 'refused',
          result: { error: { message: 'child has no VPS assignment' } },
        })),
      );
    }
    const deadline = { deadline: performance.now() / 1000 + 10 };
    for (const part of [inbox, runs, presence, mailbox]) await part.stop(deadline);
    expect(seen).toEqual([]);
  } finally {
    await app.close();
  }
});

// The Home tests inject native envelopes, so they miss CLI JsonNumber markers.
test('CLI relay preserves numeric JSON writes and schedule lists in both output formats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'relay-json-'));
  const made = world({ kind: 'manager', id: 'm_numeric' });
  const actor = { kind: 'manager' as const, id: 'm_numeric' };
  const reminder = (name: string, edit: boolean) =>
    made.database.write((tx) =>
      save(
        tx,
        actor,
        name,
        { daily: true, times: ['12:00'], zone: 'UTC', note: 'Water the beds.' },
        0,
        edit,
      ),
    );
  reminder('Water', false);
  const rows = made.database.read((sql) => list_schedules(sql, actor));
  const script = {
    id: 's1',
    name: 'Water',
    owner: 'manager',
    services: [],
    every_seconds: 300,
    last_good_at: 300,
    news_at: null,
    on: true,
    usage: { calls: 1, models: ['sample'], cost_usd: 0.001 },
  };
  const chart = {
    id: 'c1',
    name: 'Water',
    local_time: '09:00',
    zone: 'UTC',
    on: true,
    revision: 7,
    last_at: null,
  };
  const reads: Record<string, unknown> = {
    '/api/schedules': rows,
    '/api/schedules/list/charts': [chart],
    '/api/watches': { groups: [{ manager: 'Garden', scripts: [script] }], reads: [] },
  };
  const changed: unknown[] = [];
  const app = Fastify();
  const scope = install_request_lifetime(app);
  const seen: unknown[] = [];
  app.patch('/api/probe', async (request) => {
    seen.push(request.body);
    return { ok: true };
  });
  app.post('/api/schedules/Beds', async () => {
    const saved = reminder('Beds', false);
    reads['/api/schedules/Beds'] = saved;
    return saved;
  });
  app.patch('/api/schedules/Beds', async () => reminder('Beds', true));
  app.post('/api/schedules/edit/control', async (request) => {
    changed.push(request.body);
    return { ok: true };
  });
  app.post('/api/watches/Trial', async (request) => {
    changed.push(request.body);
    return { ...script, name: 'Trial', tested: false };
  });
  await app.ready();
  made.writes.app = app;
  const store = await OutboxStore.open(
    join(root, 'spool'),
    { monotonic: () => performance.now() / 1000, now_ns: () => BigInt(Date.now()) * 1_000_000n },
    { deadline: performance.now() / 1000 + 10 },
    (error) => {
      throw error;
    },
  );
  const relayed_at: (number | undefined)[] = [];
  class ConnectedOutbox extends GatewayOutbox {
    override async add(...args: Parameters<GatewayOutbox['add']>) {
      const envelope = await super.add(...args);
      relayed_at.push(stored_payload(store.lookup(envelope.submission_id)!).relayed_at_ms);
      const receipt = await made.send(
        decode_json(encode_bounded(envelope, 'QueuedEnvelope'), 'QueuedEnvelope'),
      );
      await store.acknowledge(
        receipt.submission_id,
        store.sender_id,
        Buffer.from(encode_bounded(receipt, 'AcceptanceReceipt')),
        () => this.notify_confirmed(receipt),
      );
      return envelope;
    }
  }
  const gateway = new AgentGateway({
    connections: {} as GatewayOptions['connections'],
    runner: {
      admission_stopped: false,
      authenticate: () =>
        ({
          reference: made.child,
          active_turn: null,
          owner: { kind: 'manager', id: 'm_numeric' },
        }) as MachineRunningChild,
      source_work: async (_reference, work) => work(),
      seal_admission() {},
      async quiesce() {
        throw new Error('No quiescence request');
      },
    },
    outbox: new ConnectedOutbox(store),
    presence: {} as GatewayOptions['presence'],
    client: {
      async read(request) {
        expect(Object.hasOwn(reads, request.path)).toBe(true);
        return agent_response_json(200, JSON.stringify(reads[request.path]), {
          'content-type': 'application/json',
        });
      },
    },
    request_exit() {},
    async settle_catalogs() {},
    on_failure(error) {
      throw error;
    },
  });
  const environment = {
    REGULAR_STAFF_EXECUTOR_ROOT: root,
    REGULAR_STAFF_EXECUTOR_CHILD_ID: made.child.child_id,
    REGULAR_STAFF_EXECUTOR_CAPABILITY: 'private',
  };
  const invocation = {
    ...parse(['api', 'PATCH', '/api/probe'], create_commands, environment),
    environment,
    stdin: async () => Buffer.alloc(0),
  };
  const source =
    '{"page":{"kind":"headroom.page","version":1,"title":"Relay proof","blocks":[{"type":"text","text":"Saved"}]},"nested":[-7,0,9007199254740991,-9007199254740991,1.25,1e20,true,false,null,{"count":3}],"label":"café"}';
  try {
    await gateway.start(join(root, 'run', 'executor.sock'));
    expect(
      await cli_send(invocation, 'PATCH', '/api/probe', {
        json_body: parse_numeric_json(source),
      }),
    ).toEqual({ ok: true });
    expect(seen).toEqual([JSON.parse(source)]);
    // The age limit of a relayed command counts from this saved time.
    expect(relayed_at).toEqual([expect.any(Number)]);
    // Risk: an agent that waits for the home is never told, because the message came late.
    await new ConnectedOutbox(store).add(
      {
        operation: 'cli.request',
        arguments: { method: 'PATCH', path: '/api/probe', body: {} },
        child: made.child,
        turn: null,
      },
      'runs-late',
      null,
      true,
    );
    expect(relayed_at.at(-1)).toBeUndefined();
    const text = 'export default async () => ({})';
    const schedule = (...args: string[]) =>
      run_schedule_command({
        ...invocation,
        ...parse(['schedule', ...args], create_commands, environment),
        stdin: async () => Buffer.from(text),
      });
    const listed = (await schedule('list')).stdout;
    expect(listed).toContain('Water · Manager wake');
    expect(listed).toContain('Due.');
    expect(listed).not.toContain('Next ·');
    expect(listed).toContain('Water · Chart');
    expect(listed).toContain('1 call · sample');
    expect(JSON.parse((await schedule('list', '--json')).stdout)).toEqual([
      ...rows,
      { ...script, manager: 'Garden', kind: 'script' },
      { ...chart, kind: 'chart' },
    ]);
    made.database.write((tx) => tx.run('UPDATE managers SET settled=1 WHERE id=?', [actor.id]));
    const waiting = 'The Manager is settled. Unsettle it to resume schedules.';
    const created = await schedule(
      'create',
      'Beds',
      '--daily',
      '--at',
      '12:00',
      '--note',
      'Check the beds.',
    );
    expect(created.stdout).toContain(waiting);
    reads['/api/schedules'] = made.database.read((sql) => list_schedules(sql, actor));
    expect((await schedule('list')).stdout).toContain(waiting);
    expect((await schedule('show', 'Beds')).stdout).toContain(waiting);
    expect((await schedule('edit', 'Beds', '--note', 'Check the beds.')).stdout).toContain(waiting);
    await expect(schedule('off', 'Water')).rejects.toThrow('--kind');
    await expect(schedule('stop', 'Water')).rejects.toThrow('--kind');
    await schedule('off', 'Water', '--kind', 'script');
    await schedule('edit', 'Water', '--id', 's1', '--every', '15');
    await schedule('edit', 'Water', '--kind', 'chart', '--daily', '--at', '10:00');
    await schedule('create', 'Trial', '--script', '-', '--every', '5');
    await schedule(
      'create',
      'Trial',
      '--script',
      '-',
      '--weekly',
      'monday',
      '--zone',
      'UTC',
      '--at',
      '09:00',
    );
    expect(changed).toEqual([
      { kind: 'script', id: 's1', on: false },
      { kind: 'script', id: 's1', every_minutes: 15 },
      { kind: 'chart', id: 'c1', revision: 7, times: ['10:00'] },
      { create: true, text, every_minutes: 5 },
      { create: true, text, timing: { weekly: ['monday'], zone: 'UTC', times: ['09:00'] } },
    ]);
    // Risk: a number in the input of a service call goes out as a marker, and the call fails.
    for (const [method, path] of [
      ['PATCH', '/api/probe'],
      ['POST', '/api/connections/run'],
    ] as const)
      for (const number of ['9007199254740993', '-9007199254740993'])
        await expect(
          cli_send(invocation, method, path, {
            json_body: parse_numeric_json(`{"nested":[${number}]}`),
          }),
        ).rejects.toThrow('safe integer range');
    expect(seen).toHaveLength(2);
    expect(store.pending_count()).toBe(0);
  } finally {
    await gateway.stop({ deadline: performance.now() / 1000 + 10 });
    await store.stop({ deadline: performance.now() / 1000 + 10 });
    scope.seal();
    await scope.settled();
    await app.close();
    made.database.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function chief_inbox(behavior?: NonNullable<Parameters<typeof core_setup>[0]>['behavior']) {
  const w = world({ kind: 'ticket', id: '' }, HOME_MACHINE_ID);
  w.database.write((tx) =>
    tx.run('INSERT INTO conversation_runtime_epoch VALUES(1,?)', ['test-runtime']),
  );
  const f = core_setup({ restart_of: w.database, behavior });
  await f.start();
  await f.core.start_conversation(
    new ConversationStartRequest({
      account_id: 'codex',
      conversation_id: w.child.conversation_id,
      model: 'model',
      workspace_folder: '/workspace',
    }),
  );
  w.database.write((tx) => {
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [
      w.child.conversation_id,
      w.owner.id,
    ]);
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [CHIEF_AGENT_KEY, 'core']);
  });
  const inbox = new MachineInbox(w.writes.store, w.writes.clock, w.writes.runs);
  inbox.agent_writes.conversations = f.core;
  const accept = (envelope: QueuedEnvelope) =>
    inbox.accept_batch(
      w.child.conversation_id,
      { sender_id: envelope.sender_id, items: [{ envelope, sender_refusal: null }] },
      identity,
    );
  return { w, f, inbox, accept };
}

// Fire the deadline after the transaction commits and before it announces custody.
test('recipient custody releases the sender before a native receipt and survives later inbox writes', async () => {
  const { w, f, inbox, accept } = await chief_inbox({ barrier: 'native-receipt' });
  const expiry = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
  const core_send = f.core.send.bind(f.core);
  const sender = vi.spyOn(f.core, 'send').mockImplementation((id, content, options) => {
    const admitted = options.recording_receipt!.admitted!;
    return core_send(id, content, {
      ...options,
      recording_receipt: {
        ...options.recording_receipt!,
        admitted: () => {
          expiry.abort();
          admitted();
        },
      },
    });
  });
  const first = w.envelope(1, 'message.send', {
    body: { target: { kind: 'chief', id: 'chief' }, message: 'correction', mode: 'steer' },
  });
  try {
    const result = await accept(first);
    expect(expiry.signal.aborted).toBe(true);
    expect(result.stop).toBeNull();
    const [accepted] = result.receipts;
    expect(accepted?.result).toMatchObject({
      fate: 'accepted',
      submission_id: first.submission_id,
    });
    const child = await f.child;
    await child.wait_for_barrier('native-receipt');
    const reply = await accept(
      w.envelope(2, 'message.send', {
        body: { target: { kind: 'owner', id: 'owner' }, message: 'owner reply' },
      }),
    );
    expect(reply).toMatchObject({
      stop: null,
      receipts: [{ disposition: 'accepted', result: { fate: 'recorded' } }],
    });
    expect(f.store.read_events_after(w.child.conversation_id, 0).map((row) => row.kind)).toEqual([
      'message_to_owner',
    ]);
    expect(await accept(first)).toEqual(result);
    await child.release('native-receipt');
    await vi.waitFor(() =>
      expect(
        w.database.read((sql) =>
          sql.get<{ state: string }>('SELECT state FROM messages WHERE message_id=?', [
            first.submission_id,
          ]),
        )?.state,
      ).toBe('delivered'),
    );
    expect((await child.inspect()).delivered_text).toEqual(['Role\n\ncorrection']);

    // The machine did not get that receipt, and a delete took the rights of the agent. The same
    // message again is refused, so the items behind it go on.
    w.database.write((tx) =>
      tx.run('UPDATE executor_child_assignments SET revoked_at_ms=1 WHERE child_id=?', [
        w.child.child_id,
      ]),
    );
    expect(await accept(first)).toMatchObject({
      stop: null,
      receipts: [{ submission_id: first.submission_id, disposition: 'refused' }],
    });
  } finally {
    timeout.mockRestore();
    sender.mockRestore();
    await inbox.stop({ deadline: performance.now() / 1000 + 10 });
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

test('an expired Chief link wait refuses the send and records the next owner reply', async () => {
  const { w, f, inbox, accept } = await chief_inbox();
  const expiry = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
  const held = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const lock = conversation_link_lock(`agent:${CHIEF_AGENT_KEY}`);
  const holder = lock.run_lifecycle(() => {
    entered.resolve();
    return held.promise;
  });
  const first = w.envelope(1, 'message.send', {
    body: { target: { kind: 'chief', id: 'chief' }, message: 'held Chief message' },
  });
  const reply = w.envelope(2, 'message.send', {
    body: { target: { kind: 'owner', id: 'owner' }, message: 'later owner reply' },
  });
  try {
    await entered.promise;
    const pending = accept(first);
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(15_000));
    expiry.abort();
    const refusal = await pending;
    expect(refusal).toMatchObject({
      stop: null,
      receipts: [
        {
          submission_id: first.submission_id,
          disposition: 'refused',
          result: {
            error: {
              code: 'message_admission_timed_out',
              message: expect.stringContaining('Send it again.'),
            },
          },
        },
      ],
    });
    const recorded = await accept(reply);
    expect(recorded).toMatchObject({
      stop: null,
      receipts: [{ disposition: 'accepted', result: { fate: 'recorded' } }],
    });
    expect(await accept(first)).toEqual(refusal);
    expect(await accept(reply)).toEqual(recorded);
    const events = f.store.read_events_after(w.child.conversation_id, 0);
    expect(events.map((row) => row.kind)).toEqual(['message_to_agent', 'message_to_owner']);
    expect(events[0]).toMatchObject({ payload: { delivery_failure: expect.any(String) } });
    held.resolve();
    await holder;
    await lock.run(async () => {});
    expect(
      w.database.read((sql) =>
        sql.all(
          "SELECT message_id FROM messages WHERE recipient_kind='chief' AND state!='refused'",
        ),
      ),
    ).toEqual([]);
    const fresh = await accept({ ...first, sequence: 3, submission_id: 'fresh-send' });
    expect(fresh).toMatchObject({ stop: null, receipts: [{ disposition: 'accepted' }] });
    expect(await accept(first)).toEqual(refusal);
    expect(await accept({ ...first, sequence: 3, submission_id: 'fresh-send' })).toEqual(fresh);
    await vi.waitFor(() =>
      expect(
        w.database.read((sql) =>
          sql.all(
            "SELECT message_id, state FROM messages WHERE recipient_kind='chief' AND state!='refused'",
          ),
        ),
      ).toEqual([{ message_id: 'fresh-send', state: 'delivered' }]),
    );
    // An ID never lets a changed message, another machine or another agent read a receipt.
    const repeat = { ...first, sequence: 4, submission_id: 'fresh-send' };
    const changed = structuredClone(repeat) as typeof repeat & {
      payload: { arguments: { body: { message: string } } };
    };
    changed.payload.arguments.body.message = 'other words';
    expect(() => w.writes.store.preflight(changed, { identity })).toThrow('conflicts');
    for (const [machine, source] of [
      ['other-machine', w.owner as Principal],
      [HOME_MACHINE_ID, { kind: 'chief', id: 'chief' }],
    ] as const)
      expect(() =>
        w.database.read((sql) => repeated_agent_receipt(sql, repeat, machine, source)),
      ).toThrow('conflicts');
    // A recipient that takes nothing fills up alone, and the sender hears it at once.
    w.database.write((tx) =>
      tx.run(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${MAX_PENDING_AGENT_MESSAGES})
          INSERT INTO messages(message_id,recipient_kind,recipient_id,target,payload,state,attempt_id,receipt)
          SELECT 'full-'||i,'chief','chief','','{}','waiting','a','{}' FROM n`,
      ),
    );
    const one_more = { ...first, sequence: 4, submission_id: 'one-more' };
    expect(await accept(one_more)).toMatchObject({
      stop: null,
      receipts: [
        {
          disposition: 'refused',
          result: { error: { message: expect.stringContaining('cannot retain') } },
        },
      ],
    });
    expect(
      w.database.read((sql) => sql.get("SELECT 1 FROM messages WHERE message_id='one-more'")),
    ).toBeUndefined();
    w.database.read((sql) => require_room_for_agent_message(sql, w.owner as Principal));
  } finally {
    held.resolve();
    await holder;
    timeout.mockRestore();
    await inbox.stop({ deadline: performance.now() / 1000 + 10 });
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// The link can open before the deadline while the raw core send is still pending.
test('an expired pre-custody send cannot enter the recipient journal later', async () => {
  const { w, f, inbox, accept } = await chief_inbox();
  const expiry = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
  const sending = Promise.withResolvers<{ completion: ReturnType<typeof f.core.send> }>();
  const release = Promise.withResolvers<void>();
  const core_send = f.core.send.bind(f.core);
  const sender = vi.spyOn(f.core, 'send').mockImplementation((id, content, options) => {
    const completion = release.promise.then(() => core_send(id, content, options));
    sending.resolve({ completion });
    return completion;
  });
  const item = w.envelope(1, 'message.send', {
    body: { target: { kind: 'chief', id: 'chief' }, message: 'late Chief message' },
  });
  try {
    const pending = accept(item);
    const { completion } = await sending.promise;
    expiry.abort();
    expect(await pending).toMatchObject({
      stop: null,
      receipts: [
        { disposition: 'refused', result: { error: { code: 'message_admission_timed_out' } } },
      ],
    });
    const fenced = expect(completion).rejects.toMatchObject({ name: 'AbortError' });
    release.resolve();
    await fenced;
    expect(
      w.database.read((sql) =>
        sql.all(
          "SELECT message_id FROM messages WHERE recipient_kind='chief' AND state!='refused'",
        ),
      ),
    ).toEqual([]);
  } finally {
    release.resolve();
    timeout.mockRestore();
    sender.mockRestore();
    await inbox.stop({ deadline: performance.now() / 1000 + 10 });
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// A crash can leave cleanup fenced, and that destination must refuse durably rather than stop the
// sender's inbox before its later owner reply.
test('an interrupted recipient lifecycle refuses one inbox item and admits the next owner reply', async () => {
  const w = world({ kind: 'manager', id: 'm_fenced' });
  w.database.write((tx) => {
    tx.run('INSERT INTO conversation_runtime_epoch VALUES(1,?)', ['test-runtime']);
    tx.run("INSERT INTO recipient_lifecycles VALUES('chief','chief',1,1)");
  });
  const f = core_setup({ restart_of: w.database });
  await f.start();
  await f.core.start_conversation(
    new ConversationStartRequest({
      account_id: 'codex',
      conversation_id: w.child.conversation_id,
      model: 'model',
      workspace_folder: '/workspace',
    }),
  );
  const inbox = new MachineInbox(w.writes.store, w.writes.clock, w.writes.runs);
  inbox.agent_writes.conversations = f.core;
  const first = w.envelope(1, 'message.send', {
    body: { target: { kind: 'chief', id: 'chief' }, message: 'fenced correction' },
  });
  const second = w.envelope(2, 'message.send', {
    body: { target: { kind: 'owner', id: 'owner' }, message: 'owner reply after refusal' },
  });
  try {
    const accept = (envelope: QueuedEnvelope) =>
      inbox.accept_batch(
        w.child.conversation_id,
        { sender_id: envelope.sender_id, items: [{ envelope, sender_refusal: null }] },
        identity,
      );
    await expect(accept(first)).resolves.toMatchObject({
      stop: null,
      receipts: [{ disposition: 'refused', result: { error: { code: 'validation' } } }],
    });
    expect((await w.send(first)).disposition).toBe('refused');
    await expect(accept(second)).resolves.toMatchObject({
      stop: null,
      receipts: [{ disposition: 'accepted', result: { fate: 'recorded' } }],
    });
    expect(f.store.read_events_after(w.child.conversation_id, 0).map((row) => row.kind)).toEqual([
      'message_to_owner',
    ]);
  } finally {
    await inbox.stop({ deadline: performance.now() / 1000 + 10 });
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: an agent on a joined machine creates a Ticket through the transactional inbox, and its
// chat records it twice or not at all.
test('a queued Ticket creation and proposal each record once in the chat that asked', async () => {
  const w = world({ kind: 'ticket', id: '' });
  w.database.write((tx) =>
    tx.run('INSERT INTO conversation_runtime_epoch VALUES(1,?)', ['test-runtime']),
  );
  const ticket_id = w.owner.id;
  const f = core_setup({ restart_of: w.database });
  await f.start();
  await f.core.start_conversation(
    new ConversationStartRequest({
      account_id: 'codex',
      conversation_id: w.child.conversation_id,
      model: 'model',
      workspace_folder: '/workspace',
    }),
  );
  w.database.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [w.child.conversation_id, ticket_id]),
  );
  w.writes.conversations = f.core;
  const ticket = w.database.read((sql) => read_ticket(sql, ticket_id));
  const field = ticket.workflow.stages.find((stage) => stage.id === ticket.stage)!.gating_field;
  const creation = w.envelope(1, 'ticket.create', {
    body: {
      title: 'From a joined machine',
      brief: 'Brief',
      worker_type: 'coding',
      ceiling_holder: { kind: 'owner', id: 'owner' },
    },
  });
  const item = w.envelope(2, 'ticket.propose', { ticket_id, body: { body: 'The plan' } });
  try {
    const created = await w.send(creation);
    expect(created.disposition).toBe('accepted');
    expect(await w.send(creation)).toEqual(created);
    const receipt = await w.send(item);
    expect(receipt.disposition).toBe('accepted');
    expect(await w.send(item)).toEqual(receipt);
    expect(f.store.read_events_after(w.child.conversation_id, 0).map((row) => row.payload)).toEqual(
      [
        expect.objectContaining({
          kind: 'ticket_created',
          ticket_id: (created.result as { id: string }).id,
        }),
        {
          kind: 'proposal_filed',
          ticket_id,
          ticket_title: ticket.title,
          field_label: ticket.workflow.fields.find((each) => each.id === field)!.label,
          text: 'The plan',
        },
      ],
    );

    // A machine with an older CLI sends no `read_note`. The refusal brings it the whole note.
    const message = `Start.\n${'A long line of guidance. '.repeat(80)}\nEnd of the note.`;
    const { proposal_id } = w.database.read((sql) => read_ticket(sql, ticket_id));
    w.database.write((tx) =>
      apply(
        tx,
        'decide',
        ticket_id,
        'long-note',
        { decision: 'send_back', field, proposal_id, message },
        OWNER,
        1,
      ),
    );
    const file = (sequence: number, extra: JsonObject = {}) =>
      w.send(
        w.envelope(sequence, 'ticket.propose', { ticket_id, body: { body: 'Again', ...extra } }),
      );
    const refused = await file(3);
    expect(refused.disposition).toBe('refused');
    const reason = (refused.result as { error: { message: string } }).error.message;
    expect(reason).toContain(message.replaceAll('\n', '\n  '));
    expect(reason).toMatch(
      /\nEnd your turn\. The message with this note then starts the next one\.$/,
    );
    expect((await file(4, { read_note: Number(proposal_id) })).disposition).toBe('accepted');

    // Risk: the home keeps the text of a card that a Worker designed, and drops the card.
    const structure = [
      { id: 'words', kind: 'text', label: 'Words', guidance: 'One.' },
      { id: 'page', kind: 'html', label: 'Page', guidance: 'One.' },
    ];
    const designed = await file(5, {
      body: '=== words\nPress play.\n=== page\n<p>Sounds</p>',
      card: { structure, design: { layout: ['page', 'words'] } },
    });
    expect(designed.disposition).toBe('accepted');
    const { card } = w.database.read((sql) => {
      const now_waiting = read_ticket(sql, ticket_id);
      return filed_card(sql, now_waiting, now_waiting.pending_proposal!.field)!;
    });
    expect(card).toMatchObject({ structure, values: { words: 'Press play.' } });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: A dispatch reservation written before recipient journals holds no message, so it reads as
// uncertain forever although its recipient recorded or refused the prompt.
test('an old message dispatch reservation reconciles from its recorded event', async () => {
  const w = world({ kind: 'manager', id: 'm_old' });
  w.database.write((tx) =>
    tx.run('INSERT INTO conversation_runtime_epoch VALUES(1,?)', ['test-runtime']),
  );
  const f = core_setup({ restart_of: w.database });
  await f.start();
  const target = { kind: 'chief', id: 'chief' };
  const first = w.envelope(1, 'message.send', { body: { target, message: 'old correction' } });
  const reservation = {
    sender_id: first.sender_id,
    submission_id: first.submission_id,
    disposition: 'uncertain' as const,
    accepted_at_vps_ms: 1,
    result: { target, conversation_id: null, fate: 'uncertain' },
  };
  w.database.write((tx) =>
    w.writes.store.write_position(tx, first, reservation, { dispatching: true }),
  );
  const event = (sequence: number, kind: string, payload: JsonObject = {}) =>
    w.database.write((tx) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,0)', [
        'core',
        sequence,
        kind,
        JSON.stringify({ sender_message_id: first.submission_id, ...payload }),
      ]),
    );
  try {
    expect(await w.send(first)).toEqual(reservation);
    event(1, 'prompt_delivery_refused', { refusal_reason: 'no_such_conversation' });
    expect(await w.send(first)).toEqual({
      ...reservation,
      disposition: 'accepted',
      result: {
        target,
        conversation_id: 'core',
        fate: 'refused',
        refusal_reason: 'no_such_conversation',
      },
    });
    event(2, 'prompt');
    expect(await w.send(first)).toEqual({
      ...reservation,
      disposition: 'accepted',
      result: { target, conversation_id: 'core', fate: 'accepted', submission_id: 'submission-1' },
    });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
