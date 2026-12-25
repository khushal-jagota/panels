/** The push service with its real schema, its real sender process code and a stand-in for Apple. */
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer, type Http2Server, type ServerHttp2Session } from 'node:http2';
import type { AddressInfo } from 'node:net';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Database, Services, Statement } from '../../push_service/contracts.ts';
import { network_of, respond } from '../../push_service/front.ts';
import { ContainerHost } from '../../push_service/host.ts';
import { clean_up } from '../../push_service/passes.ts';
import { serve } from '../../push_service/sender.ts';
import { live_activity_payload } from '../notifications/live_activity.ts';

const DAY = 24 * 3600 * 1000;
const START = Date.parse('2027-01-10T12:00:00Z');
const APP = 'com.khushaljagota.panels';
const CARD = `${APP}.push-type.liveactivity`;
const secret = () => randomBytes(32).toString('hex');
const pass_id = () => randomBytes(16).toString('hex');
/** Made for this test only. It belongs to no Apple account. */
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const THROWAWAY_KEY = JSON.stringify({
  key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  key_id: 'TESTKEY',
  team_id: 'TESTTEAM',
});

interface Push {
  token: string;
  headers: Record<string, unknown>;
  body: { aps: Record<string, unknown>; [field: string]: unknown };
  size: number;
}
type Answer = { status: number; reason?: string; timestamp?: number } | 'silent';
const apple = {
  answer: { status: 200 } as Answer,
  pushes: [] as Push[],
  sessions: new Set<ServerHttp2Session>(),
};
let now = START;
let apple_server: Http2Server;
let sender: Server;
let sender_url = '';
let sqlite: Sqlite.Database;
let permitted = true;
let services: Services;

function database_of(source: Sqlite.Database): Database {
  type Bound = Statement & { rows(): unknown[] };
  const prepare = (sql: string, values: unknown[] = []): Bound => {
    const rows = () => {
      const statement = source.prepare(sql);
      if (statement.reader) return statement.all(...values);
      statement.run(...values);
      return [];
    };
    return {
      bind: (...bound) => prepare(sql, bound),
      first: async <Row>() => (rows()[0] as Row | undefined) ?? null,
      run: async () => rows(),
      rows,
    };
  };
  const batch = async (statements: Statement[]) =>
    source.transaction(() =>
      statements.map((statement) => ({ results: (statement as Bound).rows() })),
    )();
  return { prepare, batch };
}
async function start_sender(key = THROWAWAY_KEY) {
  const { port } = apple_server.address() as AddressInfo;
  sender = serve(0, key, { apple: `http://127.0.0.1:${port}`, clock: () => now });
  await once(sender, 'listening');
  sender_url = `http://127.0.0.1:${(sender.address() as AddressInfo).port}`;
}
async function stop(server: Server) {
  server.close();
  server.closeAllConnections();
  await once(server, 'close');
}
beforeEach(async () => {
  now = START;
  permitted = true;
  apple.answer = { status: 200 };
  apple.pushes = [];
  apple_server = createServer();
  apple_server.on('session', (session) => {
    apple.sessions.add(session);
    session.on('close', () => apple.sessions.delete(session));
  });
  apple_server.on('stream', (stream, headers) => {
    let text = '';
    stream.on('data', (part) => (text += part));
    stream.on('end', () => {
      const token = String(headers[':path']).replace('/3/device/', '');
      const test_request = /^0+$/.test(token);
      if (!test_request)
        apple.pushes.push({ token, headers, body: JSON.parse(text), size: text.length });
      if (apple.answer === 'silent') return;
      const { status, ...detail } =
        test_request && apple.answer.status !== 403
          ? { status: 400, reason: 'BadDeviceToken' }
          : apple.answer;
      stream.respond({ ':status': status });
      stream.end(status === 200 ? '' : JSON.stringify(detail));
    });
  });
  apple_server.listen(0, '127.0.0.1');
  await once(apple_server, 'listening');
  await start_sender();
  sqlite = new Sqlite(':memory:');
  sqlite.exec(readFileSync(new URL('../../push_service/schema.sql', import.meta.url), 'utf8'));
  const ask = async (path: string, body: unknown) =>
    (await fetch(sender_url + path, { method: 'POST', body: JSON.stringify(body) })).json();
  services = {
    database: database_of(sqlite),
    sender: {
      send: (request) => ask('/send', request),
      health: (topics) => ask('/health', topics),
    },
    permits: async () => permitted,
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (sender.listening) await stop(sender);
  for (const session of apple.sessions) session.destroy();
  apple_server.close();
  sqlite.close();
});

async function call(method: string, path: string, key?: string | null, body?: unknown) {
  const request = new Request(`https://push.example${path}`, {
    method,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await respond(request, services, now);
  return { status: response.status, ...((await response.json()) as Record<string, unknown>) };
}
type Kind = 'alert' | 'card_start' | 'card_update';
function phone() {
  const id = pass_id();
  const key = secret();
  const pair = () => ({ address: secret(), token: secret() });
  const addresses: Partial<Record<Kind, { address: string; token: string }>> = {
    alert: pair(),
    card_start: pair(),
    card_update: pair(),
  };
  const put = (revision: number, change: object = {}, with_key = key) =>
    call('PUT', `/v1/passes/${id}`, with_key, { revision, addresses, ...change });
  const remove = (with_key = key) => call('DELETE', `/v1/passes/${id}`, with_key);
  const send = (kind: Kind, body: object) =>
    call('POST', '/v1/send', addresses[kind]!.address, body);
  return { id, addresses, pair, put, remove, send };
}
const sealed = (filled = 1024) => randomBytes(filled + 29).toString('base64');
const alert = (change: object = {}) => ({
  kind: 'alert',
  sealed: sealed(),
  replace_id: secret(),
  expires_at: Math.floor(now / 1000) + 300,
  urgent: false,
  ...change,
});
const card = (kind: 'start' | 'update' | 'end', change: object = {}) => ({
  kind,
  count: 3,
  skipped: 1,
  generation: START,
  at: Math.floor(now / 1000),
  ...change,
});
const rows = (sql: string) => sqlite.prepare(sql).all();
const count = (table: string) => sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
const BAD_TOKEN = { status: 400, reason: 'BadDeviceToken' };

test('an alert reaches Apple with fixed words, a valid sign-in and room to spare', async () => {
  const own = phone();
  expect(await own.put(1)).toEqual({ status: 200, code: 'saved' });
  const body = alert({ sealed: sealed(2800), urgent: true });
  expect(await own.send('alert', body)).toEqual({ status: 200, code: 'sent' });
  const [push] = apple.pushes;
  expect(push.token).toBe(own.addresses.alert!.token);
  expect(push.body).toEqual({
    aps: {
      alert: { title: 'Regular Staff', body: 'Something needs you.' },
      sound: 'default',
      'mutable-content': 1,
      'interruption-level': 'time-sensitive',
    },
    pass: own.id,
    sealed: body.sealed,
  });
  expect(push.size).toBeLessThanOrEqual(4096);
  expect(push.headers).toMatchObject({
    'apns-topic': APP,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'apns-expiration': String(body.expires_at),
    'apns-collapse-id': body.replace_id,
  });
  const [head, claims, signature] = String(push.headers.authorization)
    .replace('bearer ', '')
    .split('.');
  const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  expect(read(head)).toMatchObject({ alg: 'ES256', kid: 'TESTKEY' });
  expect(read(claims)).toEqual({ iss: 'TESTTEAM', iat: START / 1000 });
  const signed = Buffer.from(`${head}.${claims}`);
  const how = { key: publicKey, dsaEncoding: 'ieee-p1363' } as const;
  expect(verify('sha256', signed, how, Buffer.from(signature, 'base64url'))).toBe(true);

  const refused = `reply-failed-${'a'.repeat(51)}`;
  expect(await own.send('alert', alert({ replace_id: refused }))).toMatchObject({ code: 'sent' });
  expect(apple.pushes[1].headers['apns-collapse-id']).toBe(refused);
  // Neither a secret nor a message is in the database.
  const stored = JSON.stringify([rows('SELECT * FROM passes'), rows('SELECT * FROM addresses')]);
  expect(stored).not.toContain(own.addresses.alert!.address);
  expect(stored).not.toContain(body.sealed);
});

test('the locked examples that the home and the app share are accepted', async () => {
  const own = phone();
  await own.put(1);
  const file = new URL('../../ios/PanelsTests/Fixtures/locked-alerts.json', import.meta.url);
  const examples = readFileSync(file, 'utf8').matchAll(/"sealed": ?"([^"]+)"/g);
  const sizes = new Set<number>();
  for (const [, example] of examples) {
    sizes.add(example.length);
    expect(await own.send('alert', alert({ sealed: example }))).toMatchObject({ code: 'sent' });
    expect(apple.pushes.at(-1)!.body.sealed).toBe(example);
  }
  expect([...sizes].sort()).toEqual([1404, 2772, 3772]);
});

test('a card has the form of a direct card, and its address fits only its kind', async () => {
  const own = phone();
  await own.put(1);
  const seconds = now / 1000;
  for (const kind of ['start', 'update', 'end'] as const) {
    const address_kind = kind === 'start' ? 'card_start' : 'card_update';
    expect(await own.send(address_kind, card(kind))).toEqual({ status: 200, code: 'sent' });
    const content = { count: 3, skipped: 1 };
    const direct = { kind, token: '', content, generation: START };
    const push = apple.pushes.at(-1)!;
    expect(push.body).toEqual(JSON.parse(live_activity_payload(direct, seconds).toString()));
    expect(push.headers).toMatchObject({
      'apns-topic': CARD,
      'apns-push-type': 'liveactivity',
      'apns-expiration': String(seconds + 3600),
    });
  }
  expect(await own.send('alert', card('start'))).toEqual({ status: 400, code: 'bad_request' });
  expect(await own.send('card_start', card('update'))).toMatchObject({ code: 'bad_request' });
  expect(apple.pushes).toHaveLength(3);
});

test('an unknown field or a wrong form never reaches Apple', async () => {
  const own = phone();
  await own.put(1);
  const without_urgent: Record<string, unknown> = alert();
  delete without_urgent.urgent;
  for (const body of [
    alert({ title: 'Open words' }),
    alert({ sealed: sealed(1000) }),
    alert({ sealed: 'Open words' }),
    alert({ replace_id: 'Ticket 7' }),
    alert({ expires_at: String(now) }),
    alert({ expires_at: now }),
    alert({ kind: 'other' }),
    without_urgent,
    [alert()],
    null,
    alert({ sealed: 'A'.repeat(9000) }),
  ])
    expect(await own.send('alert', body as object)).toEqual({ status: 400, code: 'bad_request' });
  for (const change of [{ arrivedTitle: 'Open words' }, { count: 'Open words' }, { skipped: -1 }])
    expect(await own.send('card_update', card('update', change))).toMatchObject({ status: 400 });
  expect(await call('POST', '/v1/send', null, alert())).toMatchObject({ status: 400 });
  expect(apple.pushes).toEqual([]);
  const { alert: pair } = own.addresses;
  for (const change of [
    { home: 'https://home.example' },
    { revision: 0 },
    { revision: 1.5 },
    { addresses: {} },
    { addresses: { other: pair } },
    { addresses: { alert: { ...pair, name: 'Phone' } } },
    { addresses: { alert: { ...pair, token: 'xyz' } } },
    { addresses: { alert: pair, card_start: { ...own.pair(), token: pair!.token } } },
  ])
    expect(await own.put(9, change)).toEqual({ status: 400, code: 'bad_request' });
  expect(await call('GET', '/v1/send')).toMatchObject({ status: 404 });
  expect(await own.put(2)).toMatchObject({ code: 'saved' });
});

test('only the phone key and a higher revision change a pass, and a deleted pass stays deleted', async () => {
  const own = phone();
  const first = own.addresses.alert!;
  await own.put(5);
  expect(await own.put(6, {}, secret())).toEqual({ status: 403, code: 'wrong_key' });
  expect(await own.remove(secret())).toEqual({ status: 403, code: 'wrong_key' });
  expect(await own.put(5)).toEqual({ status: 200, code: 'saved' });
  const old = { status: 409, code: 'old_revision', revision: 5 };
  expect(await own.put(4)).toEqual(old);
  own.addresses.alert = own.pair();
  delete own.addresses.card_start;
  expect(await own.put(5)).toEqual(old);
  expect(await own.put(6)).toMatchObject({ code: 'saved' });
  expect(count('addresses')).toBe(2);
  expect(await call('POST', '/v1/send', first.address, alert())).toEqual({
    status: 410,
    code: 'gone',
  });
  // Another pass cannot take an address that somebody else has.
  const thief = phone();
  thief.addresses.alert = { ...own.addresses.alert!, token: secret() };
  expect(await thief.put(1)).toMatchObject({ code: 'bad_request' });
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });

  expect(await own.remove()).toEqual({ status: 200, code: 'deleted' });
  expect(await own.remove()).toEqual({ status: 200, code: 'deleted' });
  expect(await own.put(7)).toEqual({ status: 410, code: 'deleted' });
  expect(await own.send('alert', alert())).toEqual({ status: 410, code: 'gone' });
  expect(count('addresses')).toBe(0);
  const never_arrived = phone();
  expect(await never_arrived.remove()).toMatchObject({ code: 'deleted' });
  expect(await never_arrived.put(1)).toMatchObject({ code: 'deleted', status: 410 });
  permitted = false;
  expect(await phone().put(1)).toEqual({ status: 429, code: 'limit', retry_after: 60 });
  expect(await own.remove()).toMatchObject({ status: 429 });
});

test('a dead token deletes the address, unless the phone renewed it later', async () => {
  const own = phone();
  await own.put(1);
  const dead_at = now - 1000;
  apple.answer = { status: 410, reason: 'Unregistered', timestamp: dead_at };
  const gone = { status: 410, code: 'gone', invalidated_at_ms: dead_at };
  expect(await own.send('alert', alert())).toEqual(gone);
  apple.answer = { status: 200 };
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  apple.answer = { status: 410, reason: 'ExpiredToken', timestamp: now + 1000 };
  now += 2000;
  expect(await own.send('alert', alert())).toMatchObject({ code: 'gone' });
  apple.answer = { status: 200 };
  expect(await own.send('alert', alert())).toEqual({ status: 410, code: 'gone' });
  // Dead tokens are normal, so they never make the health bad.
  expect(await call('GET', '/health')).toMatchObject({ status: 200 });
});

test('a refused token pauses the address first, and only a second refusal deletes it', async () => {
  const own = phone();
  await own.put(1);
  apple.answer = BAD_TOKEN;
  const paused = { status: 503, code: 'unavailable', retry_after: 86400 };
  expect(await own.send('alert', alert())).toEqual(paused);
  now += 3600 * 1000;
  // A renewal does not end the pause.
  await own.put(2);
  expect(await own.send('alert', alert())).toEqual({ ...paused, retry_after: 23 * 3600 });
  expect(apple.pushes).toHaveLength(1);
  now += DAY;
  apple.answer = { status: 200 };
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  apple.answer = { status: 400, reason: 'DeviceTokenNotForTopic' };
  expect(await own.send('alert', alert())).toEqual(paused);
  now += DAY;
  expect(await own.send('alert', alert())).toEqual({ status: 410, code: 'gone' });
  expect(rows("SELECT kind FROM addresses WHERE kind = 'alert'")).toEqual([]);
});

test('a wrong setting pauses many addresses, deletes none and shows in the health', async () => {
  const phones = Array.from({ length: 7 }, phone);
  for (const own of phones) await own.put(1);
  apple.answer = BAD_TOKEN;
  const send_all = async () => {
    for (const own of phones)
      expect(await own.send('alert', alert())).toMatchObject({ code: 'unavailable' });
  };
  await send_all();
  expect(await call('GET', '/health')).toMatchObject({ code: 'bad', sends: false, pauses: false });
  // The failed sends left the window of 15 minutes. The pauses still show the fault.
  now += 16 * 60_000;
  expect(await call('GET', '/health')).toMatchObject({ code: 'bad', sends: true, pauses: false });
  now += DAY;
  // All pauses ended, so failed sends must protect the last addresses.
  for (const own of phones.slice(0, 5)) await own.send('card_update', card('update'));
  await send_all();
  expect(count('addresses')).toBe(21);
  // Pauses alone also protect an address.
  now += DAY - 60_000;
  sqlite.exec('UPDATE addresses SET paused_until = 1 WHERE rowid = 1');
  expect(await phones[0].send('alert', alert())).toMatchObject({ code: 'unavailable' });
  expect(count('addresses')).toBe(21);
});

test('the daily limit holds for the phone, and a card can still end', async () => {
  const own = phone();
  await own.put(1);
  const fill = (sends: number) => sqlite.prepare('UPDATE counts SET sends = ?').run(sends);
  await own.send('card_update', card('update'));
  fill(499);
  expect(await own.send('card_update', card('update'))).toMatchObject({ code: 'sent' });
  const limit = { status: 429, code: 'limit', retry_after: 12 * 3600 };
  for (let i = 0; i < 3; i++) expect(await own.send('card_update', card('update'))).toEqual(limit);
  // Another pass for the same token shares the count.
  const second = phone();
  second.addresses.card_update!.token = own.addresses.card_update!.token;
  await second.put(1);
  expect(await second.send('card_update', card('update'))).toEqual(limit);
  for (let i = 0; i < 50; i++)
    expect(await own.send('card_update', card('end'))).toMatchObject({ code: 'sent' });
  expect(await own.send('card_update', card('end'))).toEqual(limit);
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  now += DAY / 2;
  expect(await own.send('card_update', card('update'))).toMatchObject({ code: 'sent' });
});

test('an eleventh pass for one phone closes the one with the oldest renewal', async () => {
  const token = secret();
  const passes = Array.from({ length: 11 }, () => {
    const own = phone();
    own.addresses.alert!.token = token;
    return own;
  });
  for (const own of passes.slice(0, 10)) {
    await own.put(1);
    now += 1000;
  }
  await passes[0].put(2);
  now += 1000;
  await passes[10].put(1);
  expect(await passes[1].send('alert', alert())).toMatchObject({ code: 'gone' });
  for (const own of [passes[0], passes[2], passes[10]])
    expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  expect(await passes[1].send('card_update', card('update'))).toMatchObject({ code: 'gone' });
  expect(await passes[1].put(2)).toEqual({ status: 410, code: 'deleted' });
});

test('each answer of Apple becomes one of our codes', async () => {
  const own = phone();
  await own.put(1);
  for (const [status, reason, code] of [
    [429, 'TooManyRequests', 'unavailable'],
    [500, 'InternalServerError', 'unavailable'],
    [503, 'Shutdown', 'unavailable'],
    [403, 'InvalidProviderToken', 'unavailable'],
    [400, 'TopicDisallowed', 'unavailable'],
    [400, 'BadCollapseId', 'bad_request'],
    [413, 'PayloadTooLarge', 'bad_request'],
  ] as const) {
    apple.answer = { status, reason };
    expect(await own.send('alert', alert())).toEqual({
      status: code === 'unavailable' ? 503 : 400,
      code,
    });
  }
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
    own.addresses.alert!.token,
  );
  expect(count('addresses')).toBe(3);
});

test('one connection and one sign-in serve many messages, and a lost connection opens again', async () => {
  const own = phone();
  await own.put(1);
  const sign_in = () => apple.pushes.at(-1)!.headers.authorization;
  await own.send('alert', alert());
  const first = sign_in();
  now += 49 * 60_000;
  await own.send('alert', alert());
  expect(sign_in()).toBe(first);
  expect(apple.sessions.size).toBe(1);
  now += 60_000;
  for (const session of apple.sessions) session.destroy();
  await vi.waitFor(async () =>
    expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' }),
  );
  expect(sign_in()).not.toBe(first);
  apple.answer = 'silent';
  expect(await own.send('alert', alert())).toEqual({ status: 503, code: 'unavailable' });
  apple.answer = { status: 200 };
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
}, 20_000);

test('health tells apart the database, the sender, the key and Apple', async () => {
  const good = { database: true, sender: true, apple: true, sends: true, pauses: true };
  const apple_answers = { [APP]: 'BadDeviceToken', [CARD]: 'BadDeviceToken' };
  expect(await call('GET', '/health')).toEqual({ status: 200, code: 'ok', ...good, apple_answers });
  apple.answer = { status: 403, reason: 'InvalidProviderToken' };
  // The answer of Apple holds for five minutes, so nobody can use the page to flood Apple.
  expect(await call('GET', '/health')).toMatchObject({ status: 200 });
  now += 5 * 60_000;
  expect(await call('GET', '/health')).toMatchObject({
    status: 503,
    code: 'bad',
    apple: false,
    apple_answers: { [APP]: 'InvalidProviderToken' },
  });
  await stop(sender);
  expect(await call('GET', '/health')).toMatchObject({ code: 'bad', sender: false });
  const own = phone();
  await own.put(1);
  expect(await own.send('alert', alert())).toEqual({ status: 503, code: 'unavailable' });
  await start_sender('');
  expect(await call('GET', '/health')).toMatchObject({
    code: 'bad',
    sender: true,
    apple_answers: { [APP]: 'NoKey', [CARD]: 'NoKey' },
  });
  sqlite.exec('DROP TABLE addresses');
  expect(await call('GET', '/health')).toMatchObject({ code: 'bad', database: false });
  expect(await own.send('alert', alert())).toEqual({ status: 503, code: 'unavailable' });
});

test('the front starts the sender from its text, and again for a new version or after a stop', async () => {
  let child: ChildProcess | undefined;
  let port = 0;
  let starts = 0;
  const requests: string[] = [];
  const stored = new Map<string, string>();
  const container = {
    get running() {
      return child !== undefined;
    },
    start({ entrypoint, env }: { entrypoint: string[]; env: Record<string, string> }) {
      starts++;
      port = 20_000 + Math.floor(Math.random() * 20_000);
      const [text] = entrypoint.slice(-1);
      const command = [...entrypoint.slice(1, -1), text.replace('serve(8080,', `serve(${port},`)];
      child = spawn(process.execPath, command, { env, stdio: 'ignore' });
    },
    async destroy() {
      child?.kill('SIGKILL');
      child = undefined;
    },
    async setInactivityTimeout() {},
    getTcpPort: () => ({
      fetch: (url: string, init?: RequestInit) => {
        requests.push(new URL(url).pathname);
        return fetch(url.replace('http://sender', `http://127.0.0.1:${port}`), init);
      },
    }),
  };
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: string) => void stored.set(key, value),
  };
  class Host extends ContainerHost {
    protected readonly source = readFileSync(
      new URL('../../push_service/sender.ts', import.meta.url),
      'utf8',
    );
  }
  const host = (version: string) => new Host({ container, storage }, { VERSION: { id: version } });
  const ask = async (at: Host, path = '/health') =>
    at.fetch(new Request(`http://sender${path}`, { method: 'POST', body: '["topic"]' }));
  try {
    const first = host('1');
    const answers = await Promise.all([ask(first), ask(first)]);
    expect(await answers[0].json()).toMatchObject({ apple: { topic: 'NoKey' } });
    expect(starts).toBe(1);
    await ask(host('1'));
    expect(starts).toBe(1);
    const second = host('2');
    expect((await ask(second)).status).toBe(200);
    expect(starts).toBe(2);
    await container.destroy();
    expect((await ask(second)).status).toBe(200);
    expect(starts).toBe(3);
    // A message goes to the sender only once, even if the sender dies in that moment.
    child!.kill('SIGKILL');
    await once(child!, 'exit');
    requests.length = 0;
    expect((await ask(second, '/send')).status).toBe(503);
    expect(requests).toEqual(['/send']);
  } finally {
    await container.destroy();
  }
}, 30_000);

test('the daily job forgets old counts, unused passes and old marks of deleted passes', async () => {
  const [used, unused, deleted] = [phone(), phone(), phone()];
  for (const own of [used, unused, deleted]) await own.put(1);
  await deleted.remove();
  now += 60 * DAY;
  await used.send('alert', alert());
  await clean_up(services.database, now);
  expect([count('passes'), count('counts')]).toEqual([3, 1]);
  now += 31 * DAY;
  await clean_up(services.database, now);
  expect(rows('SELECT id FROM passes')).toEqual([{ id: used.id }]);
  expect([count('addresses'), count('counts')]).toEqual([3, 0]);
  // Nothing is left of the unused pass, so the phone can make it again.
  expect(await unused.put(2)).toEqual({ status: 200, code: 'saved' });
});

test('a network counts once, whatever the spelling of its IPv6 address', () => {
  expect(network_of('203.0.113.7')).toBe('203.0.113.7');
  for (const address of ['2001:db8::1', '2001:0DB8:0:0:ffff::', '2001:db8:0:0:1:2:3:4'])
    expect(network_of(address)).toBe('2001:db8:0:0');
});
