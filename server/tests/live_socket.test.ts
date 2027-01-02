import { seed_machine_lease } from '../machines/fixture.ts';
import { HomeCatalogRelay } from '../executor/catalog_relay.ts';
import { create_backend_runtime } from '../conversation/snapshot/composition.ts';
import { BackendPickerResources } from '../conversation/snapshot/resource_versions.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import Fastify, { type FastifyRequest } from 'fastify';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { declared_client } from '../client_versions/identity.ts';
import { requestOrigin } from '../core/http/origin.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { requestContext } from '../core/authority/identity.ts';
import { create, fixture, now } from './ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { OWNER } from '../core/contracts.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import type { StreamCloseRecord } from '../core/http/live_streams/records.ts';
import { MINIMUM_SUPPORTED_BUILD } from '../ios_compatibility/policy.ts';
import { create_manager } from '../managers/data.ts';
import { LiveSubscriptions } from '../live_updates/registry.ts';
import { install_live_socket } from '../live_updates/socket.ts';
import { initialize_server_location } from '../server_link/data.ts';
import { SERVER_LOCATION_HEADER } from '../server_link/contracts.ts';
import type { LiveEnvelope } from '../live_updates/contracts.ts';
import type { CurrentViewSnapshot } from '../shared/navigation.ts';

// Distinct gap: no test opened a real WebSocket on the real admission, the navigation producer
// and the close record. This host is the navigation admission test's host plus the live socket.
// It needs no browser, because the Mac 1 proof already covered the network path.
const LOGIN = 'owner@example.test';
const WEB_ORIGIN = 'https://panels.example.test';
const view = JSON.stringify({
  projection_version: 8,
  scope_generation: 1,
  locale: 'en-US',
  selected: { kind: 'chief', id: 'chief' },
  selected_conversation_id: null,
  windows: [],
});
const browser = { kind: 'browser', device_id: 'tab-one', version: '1' };

let app: ReturnType<typeof Fastify>;
let changes: ChangeSignal;
let navigation: ReturnType<typeof createSignalNavigationRuntime>;
let producer: SignalPublicationCoordinator;
let address: string;
let config: ReturnType<typeof loadConfig>;
let database: ReturnType<typeof fixture>;
const closes: StreamCloseRecord[] = [];

beforeEach(async () => {
  closes.length = 0;
  let attached = false;
  database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => {
        if (attached) navigation.navigationCommitStep(tx);
      },
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  attached = true;
  config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: LOGIN,
    REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: WEB_ORIGIN,
  });
  const clock = buildClock(config);
  changes = new ChangeSignal();
  const subscriptions = new LiveSubscriptions();
  app = Fastify({ forceCloseConnections: true });
  installMiddleware(app, config);
  app.post('/api/managers/chief/conversation/send', async (request: FastifyRequest) => ({
    principal: requestContext(request).principal.kind,
    name: declared_client(request.headers['x-regular-staff-client'])?.name,
    body: request.body,
  }));
  app.get('/api/artifact-catalog/ticket/example', async (request: FastifyRequest) => ({
    origin: requestOrigin(request),
  }));
  install_live_socket(app, {
    config,
    database,
    clock,
    changes,
    subscriptions,
    stream_close_sink: (record) => closes.push(record),
  });
  registerArea(
    app,
    { prefix: '/api/navigation/view', routes: navigation.routes },
    {
      database,
      config,
      clock,
      changes,
      signalAuthority: producer,
      live_subscriptions: subscriptions,
    },
  );
  subscriptions.register('conversation_view', ({ who }, sink) => {
    sink.write({ event: 'who', data: JSON.stringify(who) });
    return { close() {} };
  });
  await app.ready();
  await navigation.start();
  address = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http', 'ws');
});
afterEach(async () => {
  await app.close();
  navigation.close();
});

const headers = (extra: Record<string, string> = {}) => ({
  'Tailscale-User-Login': LOGIN,
  ...extra,
});
/** Collects every frame in order, so that a test reads them with their sequence numbers. */
function connect(extra: Record<string, string> = headers(), identity: object = browser) {
  const socket = new WebSocket(address + '/api/live', { headers: extra });
  const frames: LiveEnvelope[] = [];
  const waiting: Array<() => void> = [];
  socket.on('message', (data) => {
    frames.push(JSON.parse(String(data)) as LiveEnvelope);
    waiting.splice(0).forEach((wake) => wake());
  });
  const next = async (index: number): Promise<LiveEnvelope> => {
    while (frames.length <= index) await new Promise<void>((resolve) => waiting.push(resolve));
    return frames[index]!;
  };
  const closed = once(socket, 'close').then(([code]) => code as number);
  const hello = async () => {
    await once(socket, 'open');
    socket.send(JSON.stringify({ op: 'hello', client: identity }));
  };
  return { socket, frames, next, closed, hello };
}
async function refusal(extra: Record<string, string>): Promise<number> {
  const socket = new WebSocket(address + '/api/live', { headers: extra });
  const [, response] = await once(socket, 'unexpected-response');
  return (response as { statusCode: number }).statusCode;
}

test('the upgrade needs an allowed origin on every home and the login on a hosted one, and a socket with no origin is native', async () => {
  expect(await refusal({})).toBe(403);
  expect(await refusal(headers({ Origin: 'https://evil.example.test' }))).toBe(403);
  for (const origin of [WEB_ORIGIN, 'panels://app', undefined]) {
    const name = origin === 'panels://app' ? 'Khushal’s MacBook Pro' : undefined;
    const client = connect(
      headers(
        origin ? { Origin: origin, Host: 'panels.example.test', 'X-Forwarded-Proto': 'https' } : {},
      ),
      { ...browser, name },
    );
    await client.hello();
    expect(await client.next(0)).toMatchObject({ kind: 'ready', data: { requests: !!origin } });
    if (origin) {
      // The upgrade alone cannot prove that the write goes through HTTP admission.
      const request = {
        op: 'request',
        path: '/api/managers/chief/conversation/send',
        body: '{"text":"hello"}',
      };
      client.socket.send(JSON.stringify({ ...request, id: 1, sha: 'stale-screens' }));
      expect(await client.next(1)).toMatchObject({
        kind: 'response',
        data: { id: 1, status: 409, refused: true },
      });
      client.socket.send(JSON.stringify({ ...request, id: 2 }));
      const answer = (await client.next(2)).data as { status: number; body: string };
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({
        principal: 'owner',
        name,
        body: { text: 'hello' },
      });
      // Absolute artifact links count only when the catalog sees the same origin as HTTP.
      const path = '/api/artifact-catalog/ticket/example?limit=1';
      client.socket.send(JSON.stringify({ op: 'request', path, id: 3 }));
      const summary = (await client.next(3)).data as { body: string; digest: string };
      expect(JSON.parse(summary.body)).toEqual({ origin: WEB_ORIGIN });
      client.socket.send(JSON.stringify({ op: 'request', path, id: 4, known: summary.digest }));
      expect((await client.next(4)).data).toMatchObject({ status: 304, body: '' });
    }
    client.socket.close();
    await client.closed;
  }
  // Without Tailscale, the address of the server is the Host. A raw upgrade skips the request
  // hooks, so the HTTP write test does not cover it.
  config.trusted_ingress_provider = null;
  expect(await refusal({ Host: 'other.example.test' })).toBe(403);
  for (const origin of ['https://other.example.test', 'null'])
    expect(await refusal({ Origin: origin })).toBe(403);
  for (const origin of [address.replace('ws:', 'http:'), 'panels://app', undefined]) {
    const client = connect(origin ? { Origin: origin } : {});
    await client.hello();
    expect(await client.next(0)).toMatchObject({ kind: 'ready', data: { requests: !!origin } });
    client.socket.close();
    await client.closed;
  }
});

// The words of a page arrive here, so a wrong answer writes the wrong author into the record.
test('a screen on the socket is the person, and a command or an agent never is', async () => {
  const person = { kind: 'person', id: 'owner' };
  const not_known = { kind: 'not_known' };
  const cli = { ...browser, kind: 'cli' };
  const asks = async (extra: Record<string, string>, identity: object) => {
    const client = connect(extra, identity);
    await client.hello();
    await client.next(0);
    client.socket.send(JSON.stringify({ op: 'subscribe', id: 'page', kind: 'conversation_view' }));
    const { data } = await client.next(1);
    client.socket.close();
    await client.closed;
    return data;
  };
  for (const provider of ['tailscale', null] as const) {
    config.trusted_ingress_provider = provider;
    const allowed = provider === null ? {} : headers();
    expect(await asks(allowed, browser)).toEqual(person);
    expect(await asks(allowed, cli)).toEqual(not_known);
    expect(await asks({ ...allowed, Authorization: 'Bearer example' }, browser)).toEqual(not_known);
  }
});

// Distinct gap: the other tests never read the negotiated extension, so a lost compression option
// would pass them all. The size limit is proven on a scratch server, because no fixture frame is large.
test('compression is offered to a client that asks, and a client that does not ask works plain', async () => {
  const asks = connect();
  await asks.hello();
  expect((await asks.next(0)).kind).toBe('ready');
  expect(asks.socket.extensions).toContain('permessage-deflate');
  asks.socket.close();
  await asks.closed;

  const plain = new WebSocket(address + '/api/live', {
    headers: headers(),
    perMessageDeflate: false,
  });
  await once(plain, 'open');
  const ready = once(plain, 'message');
  plain.send(JSON.stringify({ op: 'hello', client: browser }));
  expect(JSON.parse(String((await ready)[0])).kind).toBe('ready');
  expect(plain.extensions).toBe('');
  plain.close();
});

test('the first frame refuses invalid identities, outdated clients and a removed device', async () => {
  const bad = connect();
  await once(bad.socket, 'open');
  bad.socket.send('{"op":"subscribe"}');
  expect(await bad.closed).toBe(4003);
  const old = connect(headers(), {
    kind: 'desktop',
    device_id: 'mac',
    version: '1',
    bridge_version: 1,
  });
  await old.hello();
  expect(await old.closed).toBe(4001);

  const iphone = { kind: 'ios', device_id: 'phone', version: '1' };
  const outdated = connect(headers(), { ...iphone, build: MINIMUM_SUPPORTED_BUILD - 1 });
  await outdated.hello();
  expect(await outdated.closed).toBe(4001);
  expect(outdated.frames).toEqual([]);

  const supported = connect(headers(), { ...iphone, build: MINIMUM_SUPPORTED_BUILD });
  await supported.hello();
  expect((await supported.next(0)).kind).toBe('ready');

  // Removed on another device: the open socket closes at the next change, and a new one is refused.
  database.write((tx) =>
    tx.run("UPDATE client_versions SET removed_at=1 WHERE kind='ios' AND device_id='phone'"),
  );
  changes.emit();
  expect(await supported.closed).toBe(4004);
  const removed = connect(headers(), { ...iphone, build: MINIMUM_SUPPORTED_BUILD });
  await removed.hello();
  expect(await removed.closed).toBe(4004);
  expect(removed.frames).toEqual([]);
});

test('a subscription carries the snapshot, a failed one leaves the socket open, and the close is recorded', async () => {
  const read = await fetch(
    `${address.replace('ws', 'http')}/api/navigation/view/snapshot?view=${encodeURIComponent(view)}`,
    { headers: headers(), signal: AbortSignal.timeout(5000) },
  );
  const old = await read.json();

  const client = connect();
  await client.hello();
  expect(await client.next(0)).toMatchObject({ seq: 1, sub: null, kind: 'ready' });
  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation', params: { view } }),
  );
  const snapshot = await client.next(1);
  expect(snapshot).toMatchObject({ seq: 2, sub: 'nav', kind: 'snapshot' });
  expect(snapshot.data).toEqual(old);

  // All clients receive the same Manager without a project.
  const manager = database.write((tx) => {
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-primary',NULL)",
    );
    return create_manager(tx, { title: 'Garden', project_id: null, clock: buildClock(config) }).id;
  });
  const selected = JSON.stringify({
    ...JSON.parse(view),
    selected: { kind: 'manager', id: manager },
  });
  for (const identity of [
    browser,
    { kind: 'ios', device_id: 'phone', version: '1', build: MINIMUM_SUPPORTED_BUILD },
  ]) {
    const app_client = connect(headers(), identity);
    await app_client.hello();
    await app_client.next(0);
    app_client.socket.send(
      JSON.stringify({
        op: 'subscribe',
        id: 'one',
        kind: 'navigation',
        params: { view: selected },
      }),
    );
    const { data } = (await app_client.next(1)) as { data: CurrentViewSnapshot };
    expect(data.content.records.find((row) => row.kind === 'manager')!.value).toMatchObject({
      project_id: null,
    });
    app_client.socket.close();
    await app_client.closed;
  }

  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'bad', kind: 'navigation', params: {} }),
  );
  expect(await client.next(2)).toMatchObject({
    seq: 3,
    sub: 'bad',
    kind: 'ended',
    data: { status: 422 },
  });
  // The socket has drained all prior frames. Only this isolated card commit emits.
  let observing = false;
  const cards = fixture({
    onChange: () => {
      if (observing) changes.emit();
    },
  });
  const key = parse_backend_instance_id('letta');
  const runtime = create_backend_runtime({ database: cards, config, now: () => new Date() });
  const resources = new BackendPickerResources({
    ...runtime,
    backend_ids: [key],
    machine_catalog: () => relay,
  });
  const saved = () =>
    cards.read((sql) =>
      resources.capture(sql, {} as FastifyRequest, '/api/conversation/backends')!,
    );
  const wait_result = vi
    .fn()
    .mockResolvedValueOnce({
      model_list: {
        backend_key: key,
        installed: true,
        version: '1',
        executable_path: '/fixture/letta',
        identity: null,
        available_models: [{ model_id: 'ollama/local' }],
        default_model_id: null,
        reasoning_effort_options: [],
        default_reasoning_effort: null,
        update_advisory: null,
        diagnoses: [],
        models_complete: true,
      },
    })
    .mockResolvedValue(null);
  const relay = new HomeCatalogRelay(
    cards,
    { owns_conversation: () => false },
    { machine_id: HOME_MACHINE_ID, current_identity: () => null, is_present: () => true },
    {
      put_model_list_request: async () => ({ command_id: 'fixture' }) as never,
      wait_result,
      withdraw_waiting: vi.fn(),
    },
  );
  const reading = relay.snapshot(key, { account_id: key });
  const pending = saved();
  await reading;
  const good = saved();
  expect(pending.revision).not.toBe(good.revision);
  const body = async (resource: typeof good) =>
    JSON.parse(JSON.stringify(await resource.read())).backends[0];
  expect((await body(pending)).readiness).toMatchObject({
    selectable: false,
    reason: 'Loading models…',
    models: { loading: true },
  });
  const initial = await body(good);
  expect(initial.readiness).toMatchObject({
    selectable: true,
    login: { state: 'unknown' },
    models: { stale: false },
  });
  expect(initial.readiness.models.last_good_at).toBeTruthy();
  observing = true;
  const refreshing = relay.snapshot(key, { account_id: key, refresh: true });
  const visible = await body(saved());
  expect(visible.available_models).toEqual(initial.available_models);
  expect(visible.readiness).toEqual(initial.readiness);
  await refreshing;
  expect(await client.next(3)).toMatchObject({ seq: 4, sub: null, kind: 'change' });
  observing = false;
  const updated = saved();
  expect(updated.revision).not.toBe(good.revision);
  const stale = await body(updated);
  expect(stale.available_models).toEqual(initial.available_models);
  expect(stale.readiness.models).toEqual({
    stale: true,
    reason: 'The machine did not answer in time.',
    last_good_at: initial.readiness.models.last_good_at,
  });
  expect(wait_result).toHaveBeenCalledTimes(2);

  // A background read must leave the usable list and its last failure visible.
  const advertise = (drivers: string[]) =>
    cards.write((tx) => {
      seed_machine_lease(tx, HOME_MACHINE_ID);
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.driver_kinds',json(?)) WHERE machine_id=?",
        [JSON.stringify(drivers), HOME_MACHINE_ID],
      );
    });
  advertise(['letta']);
  const held = Promise.withResolvers<null>();
  wait_result.mockReturnValueOnce(held.promise);
  relay.connected();
  await vi.waitFor(() => expect(wait_result).toHaveBeenCalledTimes(3));
  expect(relay.reading(key, key)).toBe(true);
  const during = await body(saved());
  expect(during.available_models).toEqual(initial.available_models);
  expect(during.readiness).toEqual(stale.readiness);
  expect(during.refresh_failure).toEqual(stale.refresh_failure);

  // With the first program blocked, Refresh must reach the fourth immediately.
  advertise(['codex', 'claude', 'opencode', 'letta']);
  const slow = Promise.withResolvers<null>();
  wait_result.mockReturnValueOnce(slow.promise);
  relay.connected();
  held.resolve(null);
  await vi.waitFor(() => expect(wait_result).toHaveBeenCalledTimes(4));
  const first = parse_backend_instance_id('codex');
  await relay.snapshot(key, { account_id: key, refresh: true });
  expect(relay.reading(first, first)).toBe(true);
  expect(wait_result).toHaveBeenCalledTimes(5);
  slow.resolve(null);
  // Only the two programs in between still need a read.
  await vi.waitFor(() => expect(wait_result).toHaveBeenCalledTimes(7));
  await relay.stop({ deadline: performance.now() / 1000 + 5 });

  client.socket.close();
  expect(await client.closed).toBe(1005);
  await vi.waitFor(() =>
    expect(closes.at(-1)).toMatchObject({
      route: '/api/live',
      client_kind: 'browser',
      device_id: 'tab-one',
      closed_by: 'peer',
      close_code: 1005,
      last_sequence: 4,
    }),
  );
});

test('a stopping server closes its sockets with "server restarting"', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  const closing = app.close();
  expect(await client.closed).toBe(4002);
  await closing;
  expect(closes.at(-1)).toMatchObject({ closed_by: 'server_pre_close', close_code: 4002 });
});

// Risk: a raw upgrade skips the request hook, so a server that moved kept its old live connections
// and took new ones. The app then looked connected and showed old data.
test('a server that moved ends its live connections and refuses new ones with its new address', async () => {
  const location = initialize_server_location(database);
  const client = connect();
  await client.hello();
  await client.next(0);
  database.write((tx) =>
    tx.run("UPDATE server_link SET state='moved', server_url='https://new.example.test'"),
  );
  changes.emit();
  expect(await client.closed).toBe(4002);
  expect(client.frames.map(({ kind }) => kind)).not.toContain('change');

  const late = new WebSocket(address + '/api/live', { headers: headers() });
  const [, response] = (await once(late, 'unexpected-response')) as [unknown, IncomingMessage];
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  const moved = { ...location, state: 'moved', server_url: 'https://new.example.test' };
  expect(response.statusCode).toBe(503);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual(moved);
  const header = response.headers[SERVER_LOCATION_HEADER] as string;
  expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual(moved);
});

// Distinct gap: a permit assertion cannot prove that the real delivery ends. The producer is
// revoked for real, and the same host then admits a fresh snapshot after reattachment.
test('revoking the producer ends an open navigation subscription and reattachment admits a fresh snapshot', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  const subscribe = (id: string) =>
    client.socket.send(
      JSON.stringify({ op: 'subscribe', id, kind: 'navigation', params: { view } }),
    );
  subscribe('before');
  const old = (await client.next(1)).data as CurrentViewSnapshot;
  producer.invalidate('detached');
  expect(await client.next(2)).toMatchObject({ sub: 'before', kind: 'ended' });
  expect(() => producer.validate(old.authority)).toThrow();
  navigation.close();
  navigation.attach();
  subscribe('after');
  const fresh = (await client.next(3)).data as CurrentViewSnapshot;
  expect(fresh.mode).toBe('current');
  expect(fresh.authority.permit.installation_id).not.toBe(old.authority.permit.installation_id);
  // A device keeps its unsent skips under this name, so it must outlast a restart.
  expect(fresh.authority.permit.scope).toBe(old.authority.permit.scope);
  expect(fresh.authority.delivery_session_id).toBe(old.authority.delivery_session_id);
});

// Distinct gap: a scope change used to open a new subscription and resend every row. This proves,
// on the real socket and delivery, that the same subscription answers with only the rows it lacks.
test('a scope change on an open navigation subscription answers with a rescope, not a snapshot', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation', params: { view } }),
  );
  const first = (await client.next(1)).data as CurrentViewSnapshot;
  expect(first.content.records.length).toBeGreaterThan(0);
  const next = JSON.stringify({
    ...JSON.parse(view),
    scope_generation: 2,
    windows: [
      {
        section: 'rail_parents',
        owner: null,
        group: 'all',
        child_filter: 'all',
        anchor: null,
        direction: 'after',
        limit: 60,
      },
    ],
  });
  client.socket.send(JSON.stringify({ op: 'rescope', id: 'nav', params: { view: next } }));
  const rescope = await client.next(2);
  expect(rescope).toMatchObject({ sub: 'nav', kind: 'rescope' });
  const data = rescope.data as {
    scope_generation: number;
    view_id: string;
    previous_content_version: string;
    upserts: Array<{ kind: string; id: string }>;
  };
  expect(data.scope_generation).toBe(2);
  expect(data.view_id).not.toBe(first.view_id);
  expect(data.previous_content_version).toBe(first.content_version);
  const held = new Set(first.content.records.map((row) => `${row.kind}:${row.id}`));
  expect(data.upserts.filter((row) => held.has(`${row.kind}:${row.id}`))).toEqual([]);
  // Unchanged windows stay with the client. A scope that repeats itself sends no window.
  client.socket.send(
    JSON.stringify({
      op: 'rescope',
      id: 'nav',
      params: { view: JSON.stringify({ ...JSON.parse(next), scope_generation: 3 }) },
    }),
  );
  const repeat = (await client.next(3)).data as {
    window_order: string[];
    windows: unknown[];
    upserts: unknown[];
  };
  expect(repeat).toMatchObject({ windows: [], upserts: [] });
  expect(repeat.window_order).toHaveLength(1);

  // A revision that changes nothing in this view waits for the next patch or for the heartbeat.
  let read = 3;
  const free = create(database, { title: 'Free' });
  const edit = async (title: string) => {
    const change = { edit: { title }, principal: OWNER, now, title_max_chars: 200 };
    database.write((tx) => apply(tx, 'edit', free.id, change));
    changes.emit();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return database.read((sql) =>
      String(sql.get<{ revision: number }>('SELECT revision FROM navigation_meta')!.revision),
    );
  };
  const revision = await edit('First');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15_000);
  changes.emit();
  while ((await client.next(++read)).kind === 'change');
  expect(await client.next(read)).toMatchObject({
    kind: 'checkpoint',
    data: { coverage: { revision } },
  });
  await edit('Second');
  database.write((tx) => {
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-primary',NULL)",
    );
    create_manager(tx, { title: 'Garden', project_id: null, clock: buildClock(config) });
  });
  changes.emit();
  while ((await client.next(++read)).kind === 'change');
  clock.mockRestore();
  expect(await client.next(read)).toMatchObject({
    kind: 'patch',
    data: { previous_coverage: { revision } },
  });

  const blocker = create(database, { title: 'Blocker' });
  // 520 more Tickets go past the 512 records of a page read.
  database.write((tx) => {
    for (const table of ['records', 'view_index', 'view_memberships']) {
      const columns = tx
        .all<{ name: string }>('SELECT name FROM pragma_table_info(?)', [`navigation_${table}`])
        .map(({ name }) => (name === 'id' ? "'quiet_'||n" : name));
      tx.run(
        `WITH RECURSIVE copies(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM copies WHERE n<520)
        INSERT INTO navigation_${table} SELECT ${columns.join(',')}
        FROM navigation_${table}, copies WHERE kind='ticket' AND id=?`,
        [free.id],
      );
    }
  });
  type Rows = {
    scope_generation: number;
    upserts: Array<{ kind: string; id: string; value: { group?: string } }>;
    windows: CurrentViewSnapshot['content']['windows'];
  };
  let scope = 3;
  /** The next frame of the asked scope that holds rows, past change signals and checkpoints. */
  const rows = async (): Promise<Rows> => {
    for (;;) {
      const { kind, data } = await client.next(++read);
      if ((kind === 'patch' || kind === 'rescope') && (data as Rows).scope_generation === scope)
        return data as Rows;
    }
  };
  const sidebar = {
    ...JSON.parse(next),
    windows: [{ ...JSON.parse(next).windows[0], section: 'active_tickets', limit: 0 }],
  };
  const ask = (selected: object | null) =>
    client.socket.send(
      JSON.stringify({
        op: 'rescope',
        id: 'nav',
        params: { view: JSON.stringify({ ...sidebar, selected, scope_generation: ++scope }) },
      }),
    );
  ask(null);
  const whole = await rows();
  expect(whole.windows[0]).toMatchObject({ total: 522, next: null, previous: null });
  expect(whole.windows[0].members).toHaveLength(522);
  expect(whole.upserts.filter((row) => row.kind === 'ticket')).toHaveLength(522);
  ask({ kind: 'ticket', id: free.id });
  expect(await rows()).toMatchObject({ upserts: [], windows: [] });
  ask(null);
  await rows();
  const listed = (sent: Rows) => sent.windows[0].members.some((row) => row.id === free.id);
  database.write((tx) => apply(tx, 'block', blocker.id, free.id, now));
  changes.emit();
  expect(listed(await rows())).toBe(false);
  database.write((tx) => apply(tx, 'unblock', blocker.id, free.id, now));
  changes.emit();
  const freed = await rows();
  expect(listed(freed)).toBe(true);
  expect(freed.upserts.map((row) => [row.id, row.value.group])).toContainEqual([free.id, 'agent']);

  // A refused scope ends only that subscription, with the status a subscribe would get.
  client.socket.send(JSON.stringify({ op: 'rescope', id: 'nav', params: {} }));
  while ((await client.next(++read)).kind !== 'ended');
  expect(await client.next(read)).toMatchObject({ sub: 'nav', data: { status: 422 } });
  changes.emit();
  expect(await client.next(++read)).toMatchObject({ sub: null, kind: 'change' });
});
