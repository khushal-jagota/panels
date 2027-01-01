/** The push service with its real schema, its real sender process code and a stand-in for Apple. */
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import {
  createServer,
  type Http2Server,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type {
  Database,
  Networks,
  RequestKind,
  Services,
  Statement,
} from '../../push_service/contracts.ts';
import { networks_of, respond } from '../../push_service/front.ts';
import { HeldHealth, read_health } from '../../push_service/health.ts';
import { ContainerHost, sender_of } from '../../push_service/host.ts';
import { KeptAnswers } from '../../push_service/kept.ts';
import { clean_up } from '../../push_service/passes.ts';
import { ANSWER_MS, serve } from '../../push_service/sender.ts';
import { APNS_TIMEOUT_SECONDS } from '../notifications/config.ts';
import type { NotificationIntent } from '../notifications/contracts.ts';
import { failed_reply_tag } from '../notifications/logic/failed_reply.ts';
import { live_activity_payload } from '../notifications/payload.ts';
import { is_possible_generation } from '../notifications/logic/live_activity.ts';
import { ServiceSender } from '../notifications/service_sender.ts';
import { free_loopback_port } from '../testing/free_port.ts';
import { open_alert } from '../notifications/testing/open_alert.ts';

const DAY = 24 * 3600 * 1000;
const START = Date.parse('2027-01-10T12:00:00Z');
const APP = 'com.khushaljagota.panels';
const CARD = `${APP}.push-type.liveactivity`;
const real_fetch = globalThis.fetch;
const secret = () => randomBytes(32).toString('hex');
const pass_id = () => randomBytes(16).toString('hex');
/** Made for this test only. It belongs to no Apple account. */
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const THROWAWAY_KEY = JSON.stringify({
  key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  key_id: 'TESTKEY',
  team_id: 'TESTTEAM',
});

const PROOF_KEY = secret();
const proof_of = (token: string) =>
  createHmac('sha256', Buffer.from(PROOF_KEY, 'hex'))
    .update(`rs-phone-proof-1 ${token}`)
    .digest('hex');

interface Push {
  token: string;
  headers: Record<string, unknown>;
  body: { aps: Record<string, unknown>; [field: string]: unknown };
  size: number;
}
type Answer = { status: number; reason?: string; timestamp?: number } | 'silent';
const apple = {
  answer: { status: 200 } as Answer,
  delay: 0,
  opened: 0,
  pushes: [] as Push[],
  sessions: new Set<ServerHttp2Session>(),
};
let now = START;
let apple_server: Http2Server;
let sender: Server;
let sender_url = '';
let sqlite: Sqlite.Database;
let refused_requests: RequestKind | null = null;
let asked_networks: [RequestKind, Networks][] = [];
/** Runs once, just before the next transaction. It stands for a request at the same moment. */
let meanwhile: (() => Promise<unknown>) | null = null;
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
  const batch = async (statements: Statement[]) => {
    const other = meanwhile;
    meanwhile = null;
    await other?.();
    return source.transaction(() =>
      statements.map((statement) => ({ results: (statement as Bound).rows() })),
    )();
  };
  return { prepare, batch };
}
async function start_sender(key = THROWAWAY_KEY, answer_ms?: number) {
  const { port } = apple_server.address() as AddressInfo;
  sender = serve(0, key, { apple: `http://127.0.0.1:${port}`, clock: () => now, answer_ms });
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
  refused_requests = null;
  asked_networks = [];
  meanwhile = null;
  apple.answer = { status: 200 };
  apple.pushes = [];
  apple.delay = 0;
  apple.opened = 0;
  apple_server = createServer();
  apple_server.on('session', (session) => {
    apple.opened += 1;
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
      const reply = () => {
        if (stream.destroyed) return;
        (stream as ServerHttp2Stream).respond({ ':status': status });
        stream.end(status === 200 ? '' : JSON.stringify(detail));
      };
      if (apple.delay) setTimeout(reply, apple.delay);
      else reply();
    });
  });
  apple_server.listen(0, '127.0.0.1');
  await once(apple_server, 'listening');
  await start_sender();
  sqlite = new Sqlite(':memory:');
  sqlite.exec(readFileSync(new URL('../../push_service/schema.sql', import.meta.url), 'utf8'));
  const ask = async (path: string, body: unknown) =>
    (await fetch(sender_url + path, { method: 'POST', body: JSON.stringify(body) })).json();
  const database = database_of(sqlite);
  services = {
    database,
    proof_key: PROOF_KEY,
    send: (request) => ask('/send', request),
    proof_wait: async (networks) => (await ask('/proof-wait', networks)).wait,
    // A later test proves how long the state holds.
    health: () =>
      read_health(database, services.proof_key, (topics) => ask('/health', topics), now),
    permits: async (requests, networks) => {
      asked_networks.push([requests, networks]);
      return requests !== refused_requests;
    },
    kept: new KeptAnswers(),
    finish: () => {},
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (sender.listening) await stop(sender);
  for (const session of apple.sessions) session.destroy();
  apple_server.close();
  sqlite.close();
});

async function call(
  method: string,
  path: string,
  key?: string | null,
  body?: unknown,
  from?: string,
) {
  const request = new Request(`https://push.example${path}`, {
    method,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(from ? { 'cf-connecting-ip': from } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await respond(request, services, now);
  const answer = (await response.json()) as Record<string, unknown>;
  return { ...answer, status: response.status } as Record<string, unknown>;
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
  // The real phone has the proof of its own alert token.
  const put = (revision: number, change: object = {}, with_key = key) =>
    call('PUT', `/v1/passes/${id}`, with_key, {
      revision,
      proof: proof_of(addresses.alert!.token),
      addresses,
      ...change,
    });
  const remove = (with_key = key) => call('DELETE', `/v1/passes/${id}`, with_key);
  const send = (kind: Kind, body: object) =>
    call('POST', '/v1/send', addresses[kind]!.address, body);
  return { id, addresses, pair, put, remove, send };
}
const ask_proof = (token: string, from?: string) =>
  call('POST', '/v1/proofs', null, { token }, from);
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
/** The front keeps the state for a minute, so each question here is one of a new copy of the front. */
const ask_health = () => {
  services.kept = new KeptAnswers();
  return call('GET', '/health');
};
const rows = (sql: string) => sqlite.prepare(sql).all();
const count = (table: string) => sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
const BAD_TOKEN = { status: 400, reason: 'BadDeviceToken' };

/** For a test that waits until the sender gives up. */
async function answer_within(answer_ms: number) {
  await stop(sender);
  await start_sender(THROWAWAY_KEY, answer_ms);
}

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
    'apns-collapse-id': createHash('sha256').update(`${own.id} ${body.replace_id}`).digest('hex'),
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
    alert({ urgent: 'yes' }),
    [alert()],
    null,
    alert({ sealed: 'A'.repeat(9000) }),
  ])
    expect(await own.send('alert', body as object)).toEqual({ status: 400, code: 'bad_request' });
  // The body is correct, but the spaces make it larger than 4 KiB.
  const { address } = own.addresses.alert!;
  const filled = (bytes: number) =>
    new Request('https://push.example/v1/send', {
      method: 'POST',
      headers: { authorization: `Bearer ${address}` },
      body: JSON.stringify(alert({ sealed: sealed(2800) })).padEnd(bytes),
    });
  expect((await respond(filled(4097), services, now)).status, 'a large body').toBe(400);
  for (const change of [
    { arrivedTitle: 'Open words' },
    { count: 'Open words' },
    { skipped: -1 },
    { at: Math.floor(now / 1000) + 301 },
  ])
    expect(await own.send('card_update', card('update', change))).toMatchObject({ status: 400 });
  expect(await call('POST', '/v1/send', null, alert())).toMatchObject({ status: 400 });
  // An address fits only its kind.
  expect(await own.send('alert', card('start'))).toEqual({ status: 400, code: 'bad_request' });
  expect(await own.send('card_start', card('update'))).toMatchObject({ code: 'bad_request' });
  expect(apple.pushes).toEqual([]);
  const { alert: pair } = own.addresses;
  for (const change of [
    { home: 'https://home.example' },
    { revision: 0 },
    { revision: 1.5 },
    { addresses: {} },
    { addresses: { other: pair } },
    { addresses: { card_start: own.pair() } },
    { proof: 'Open words' },
    { addresses: { alert: { ...pair, name: 'Phone' } } },
    { addresses: { alert: { ...pair, token: 'xyz' } } },
    { addresses: { alert: pair, card_start: { ...own.pair(), token: pair!.token } } },
  ])
    expect(await own.put(9, change)).toEqual({ status: 400, code: 'bad_request' });
  expect(await call('GET', '/v1/send')).toMatchObject({ status: 404 });
  expect(await own.put(2)).toMatchObject({ code: 'saved' });
  // The largest correct requests.
  expect((await respond(filled(4096), services, now)).status).toBe(200);
  const long = () => ({ address: secret(), token: randomBytes(256).toString('hex') });
  const addresses = { alert: long(), card_start: long(), card_update: long() };
  const proof = proof_of(addresses.alert.token);
  expect(await own.put(Number.MAX_SAFE_INTEGER, { addresses, proof })).toMatchObject({
    code: 'saved',
  });
});

test('only the phone key and a higher revision change a pass, also at the same moment, and a deleted pass stays deleted', async () => {
  const own = phone();
  const first = own.addresses.alert!;
  // A late renewal of a pass that is not there any more. Nothing is stored.
  expect(await own.put(5)).toEqual({ status: 410, code: 'deleted' });
  await own.put(1);
  await own.put(5);
  expect(await own.put(6, {}, secret())).toEqual({ status: 403, code: 'wrong_key' });
  expect(await own.remove(secret())).toEqual({ status: 403, code: 'wrong_key' });
  const old = { status: 409, code: 'old_revision', revision: 5 };
  const addresses = () => rows('SELECT * FROM addresses ORDER BY kind');
  const original = addresses();
  expect(await own.put(5, { addresses: { alert: first } })).toEqual(old);
  expect(await own.put(5)).toEqual({ status: 200, code: 'saved' });
  expect(addresses()).toEqual(original);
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
  // Two requests for one pass at the same moment never mix.
  const busy = phone();
  await busy.put(1);
  const later = busy.addresses;
  const again = { status: 503, code: 'unavailable', retry_after: 1 };
  busy.addresses.alert = busy.pair();
  const other = busy.pair();
  const early = {
    proof: proof_of(other.token),
    addresses: { ...busy.addresses, alert: other },
  };
  meanwhile = () => busy.put(3);
  expect(await busy.put(2, early)).toEqual(again);
  expect(rows('SELECT revision FROM passes WHERE deleted = 0')).toContainEqual({ revision: 3 });
  expect(await call('POST', '/v1/send', later.alert!.address, alert())).toMatchObject({
    code: 'sent',
  });
  expect(await call('POST', '/v1/send', early.addresses.alert.address, alert())).toMatchObject({
    code: 'gone',
  });
  meanwhile = () => busy.remove();
  expect(await busy.put(4)).toEqual(again);
  expect(count('addresses')).toBe(0);
  expect(await busy.put(4)).toEqual({ status: 410, code: 'deleted' });
  // The first request of a pass, two times.
  const fresh = phone();
  meanwhile = () => fresh.put(1);
  expect(await fresh.put(1)).toEqual(again);
  expect(await fresh.put(1)).toMatchObject({ code: 'saved' });

  refused_requests = 'passes';
  expect(await phone().put(1)).toEqual({ status: 429, code: 'limit', retry_after: 60 });
  expect(await own.remove()).toMatchObject({ status: 429 });
  expect(await ask_proof(secret())).toMatchObject({ status: 429 });
});

test('only a dead token deletes the address, and a refused one pauses it for a day', async () => {
  const own = phone();
  await own.put(1);
  // The phone renewed it after the time that Apple names.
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
  expect(await ask_health()).toMatchObject({ status: 200 });

  const refused = phone();
  await refused.put(1, { addresses: { alert: refused.addresses.alert } });
  apple.pushes = [];
  apple.answer = BAD_TOKEN;
  const paused = { status: 503, code: 'unavailable', retry_after: 86400 };
  expect(await refused.send('alert', alert())).toEqual(paused);
  // A renewal does not end the pause, and nothing goes to Apple.
  const pause = now + DAY;
  now += 3600 * 1000;
  const loser = phone();
  const saved = { status: 200, code: 'saved' };
  // Leave rows that cleanup for the losing phone would remove.
  expect(await loser.put(1)).toEqual(saved);
  sqlite.prepare('UPDATE passes SET deleted = 1 WHERE id = ?').run(loser.id);
  const other = sqlite.prepare('SELECT * FROM addresses WHERE pass_id = ? ORDER BY kind');
  const untouched = other.all(loser.id);
  const competing = { ...refused.pair(), token: loser.addresses.alert!.token };
  let won: unknown;
  meanwhile = async () => {
    // Keep the clock fixed. The winner adds two addresses without removing any.
    won = await refused.put(2);
  };
  expect(
    await refused.put(2, { addresses: { alert: competing }, proof: proof_of(competing.token) }),
  ).toEqual({
    status: 503,
    code: 'unavailable',
    retry_after: 1,
  });
  expect(won).toEqual(saved);
  expect.soft(other.all(loser.id)).toEqual(untouched);
  expect(
    sqlite
      .prepare(
        'SELECT kind, hash, token, paused_until FROM addresses WHERE pass_id = ? ORDER BY kind',
      )
      .all(refused.id),
  ).toEqual(
    Object.entries(refused.addresses).map(([kind, pair]) => ({
      kind,
      hash: createHash('sha256').update(pair.address).digest('hex'),
      token: pair.token,
      paused_until: kind === 'alert' ? pause : null,
    })),
  );
  expect(await refused.send('alert', alert())).toEqual({ ...paused, retry_after: 23 * 3600 });
  expect(apple.pushes).toHaveLength(1);
  now += DAY;
  apple.answer = { status: 200 };
  expect(await refused.send('alert', alert())).toMatchObject({ code: 'sent' });
});

test('a wrong setting deletes no phone, however many other passes there are', async () => {
  const phones = Array.from({ length: 30 }, phone);
  for (const own of phones) {
    await own.put(1);
    await own.send('alert', alert());
  }
  for (let i = 0; i < 400; i++) await phone().put(1);
  apple.answer = { status: 400, reason: 'DeviceTokenNotForTopic' };
  for (let day = 0; day < 3; day++) {
    for (const own of phones) {
      expect(await own.send('alert', alert())).toMatchObject({ code: 'unavailable' });
      now += 16 * 60_000;
    }
    now += 25 * 3600 * 1000;
  }
  // The repair works at once for an address whose pause ended.
  apple.answer = { status: 200 };
  for (const own of phones)
    expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
});

test('the alarm hears refused alerts, and nothing that one phone can cause', async () => {
  const strangers = Array.from({ length: 7 }, phone);
  for (const own of strangers) {
    await own.put(1);
    await own.send('alert', alert());
    // New tokens for the cards, which nobody proves.
    own.addresses.card_start = own.pair();
    own.addresses.card_update = own.pair();
    await own.put(2);
  }
  apple.answer = BAD_TOKEN;
  for (const own of strangers) {
    await own.send('card_start', card('start'));
    await own.send('card_update', card('update'));
    await ask_proof(secret());
  }
  apple.answer = { status: 429, reason: 'TooManyRequests' };
  for (let i = 0; i < 20; i++) await strangers[0].send('alert', alert());
  expect(await ask_health()).toMatchObject({ code: 'ok', sends: true, pauses: true });

  apple.answer = BAD_TOKEN;
  for (const own of strangers) await own.send('alert', alert());
  expect(await ask_health()).toMatchObject({ code: 'bad', pauses: false });
  now += 16 * 60_000;
  expect(await ask_health()).toMatchObject({ code: 'bad', sends: true, pauses: false });
});

test('the daily limits hold for the phone and for the whole service, and a card can still end', async () => {
  const own = phone();
  await own.put(1);
  const fill = (sends: number) =>
    sqlite.prepare("UPDATE counts SET total = ? WHERE subject LIKE '%:card_update'").run(sends);
  await own.send('card_update', card('update'));
  fill(499);
  expect(await own.send('card_update', card('update'))).toMatchObject({ code: 'sent' });
  const limit = { status: 429, code: 'limit', retry_after: 12 * 3600 };
  for (let i = 0; i < 3; i++) expect(await own.send('card_update', card('update'))).toEqual(limit);
  // Another pass and new card tokens of the same phone share the count.
  const second = phone();
  second.addresses.alert!.token = own.addresses.alert!.token;
  await second.put(1);
  expect(await second.send('card_update', card('update'))).toEqual(limit);
  // A send that Apple does not take does not count, so a card can end after a long fault.
  apple.answer = { status: 503, reason: 'ServiceUnavailable' };
  const { send } = services;
  for (let i = 0; i < 120; i++) {
    // In the second half, our own sender gives no answer.
    if (i === 60) services.send = async () => Promise.reject(new Error('off'));
    expect(await own.send('card_update', card('end'))).toMatchObject({ code: 'unavailable' });
  }
  services.send = send;
  apple.answer = { status: 200 };
  for (let i = 0; i < 50; i++)
    expect(await own.send('card_update', card('end'))).toMatchObject({ code: 'sent' });
  expect(await own.send('card_update', card('end'))).toEqual(limit);
  for (let i = 0; i < 50; i++)
    expect(await own.send('card_start', card('start'))).toMatchObject({ code: 'sent' });
  expect(await own.send('card_start', card('start'))).toEqual(limit);
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  now += DAY / 2;
  expect(await own.send('card_update', card('update'))).toMatchObject({ code: 'sent' });

  now += DAY;
  await clean_up(services.database, now);
  const fresh = phone();
  await fresh.put(1);
  await fresh.send('alert', alert());
  await ask_proof(secret());
  const totals = () =>
    rows("SELECT subject, total FROM counts WHERE subject LIKE 'all %' ORDER BY subject");
  const one_each = [
    { subject: 'all pass changes', total: 1 },
    { subject: 'all proofs', total: 1 },
    { subject: 'all sends', total: 1 },
  ];
  expect(totals()).toEqual(one_each);
  // What changes nothing, or is above the limit of its phone, is not in a total.
  await fresh.put(1);
  await phone().remove();
  await fresh.remove(secret());
  await phone().send('alert', alert());
  const full = 'UPDATE counts SET total = ? WHERE subject LIKE ?';
  sqlite.prepare(full).run(500, '%:alert');
  expect(await fresh.send('alert', alert())).toMatchObject({ code: 'limit' });
  expect(totals()).toEqual(one_each);
  sqlite.prepare(full).run(1, '%:alert');

  // The last request of each total goes through. The next one writes nothing and reaches nobody.
  const calls = vi.spyOn(services, 'send');
  const places = vi.spyOn(services, 'proof_wait');
  let revision = 2;
  const leaving = phone();
  await leaving.put(1);
  const kinds: [string, number, (() => Promise<object>)[]][] = [
    ['all sends', 30_000, [() => fresh.send('alert', alert())]],
    ['all proofs', 10_000, [() => ask_proof(secret())]],
    ['all pass changes', 10_000, [() => fresh.put(revision++), () => phone().put(1)]],
  ];
  for (const [subject, most, requests] of kinds) {
    sqlite.prepare(full).run(most - 1, subject);
    expect(await requests[0](), subject).toMatchObject({ status: 200 });
    const reached = () => [
      rows('SELECT total_changes()'),
      apple.pushes.length,
      calls.mock.calls.length,
      places.mock.calls.length,
    ];
    const before = reached();
    for (const request of requests)
      expect(await request(), subject).toEqual({
        status: 503,
        code: 'unavailable',
        retry_after: DAY / 1000,
      });
    expect(reached()).toEqual(before);
    // Who turns notifications off must be sure, so a delete never waits for a total.
    if (subject === 'all pass changes') {
      expect(await leaving.remove()).toEqual({ status: 200, code: 'deleted' });
      expect(rows(`SELECT * FROM addresses WHERE pass_id = '${leaving.id}'`)).toEqual([]);
      expect(await leaving.send('alert', alert())).toMatchObject({ code: 'gone' });
      const deleted = rows('SELECT total_changes()');
      expect(await leaving.remove()).toEqual({ status: 200, code: 'deleted' });
      expect(await leaving.remove(secret())).toMatchObject({ code: 'wrong_key' });
      expect(rows('SELECT total_changes()')).toEqual(deleted);
    }
    // The other totals still have room.
    sqlite.prepare(full).run(1, subject);
  }
  for (const [subject, most] of kinds) sqlite.prepare(full).run(most, subject);
  now += DAY;
  for (const [subject, , requests] of kinds)
    expect(await requests[0](), subject).toMatchObject({ status: 200 });
});

test('an eleventh pass of one phone closes the one with the oldest renewal', async () => {
  const { token } = phone().addresses.alert!;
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

test('only the phone that gets the proof can make a pass for its alert token', async () => {
  const own = phone();
  await own.put(1);
  const { token } = own.addresses.alert!;
  // With the token alone.
  const needed = { status: 403, code: 'proof_needed' };
  for (const change of [{ proof: undefined }, { proof: secret() }, { proof: proof_of(secret()) }]) {
    const other = phone();
    other.addresses.alert!.token = token;
    expect(await other.put(1, change)).toEqual(needed);
  }
  expect(count('passes')).toBe(1);
  // A renewal needs no proof. A new alert token does, and until then the pass stays as it is.
  expect(await own.put(2, { proof: secret() })).toMatchObject({ code: 'saved' });
  const before = own.addresses.alert!;
  own.addresses.alert = own.pair();
  expect(await own.put(3, { proof: undefined })).toEqual(needed);
  expect(await call('POST', '/v1/send', before.address, alert())).toMatchObject({ code: 'sent' });
  expect(await own.put(3)).toMatchObject({ code: 'saved' });
});

test('a foreign token in the card fields cannot close a pass or use up its limits', async () => {
  const own = phone();
  await own.put(1);
  const others = Array.from({ length: 10 }, phone);
  const second = secret();
  for (const other of others) {
    now += 1000;
    other.addresses.alert!.token = second;
    other.addresses.card_start!.token = own.addresses.alert!.token;
    other.addresses.card_update!.token = own.addresses.card_update!.token;
    expect(await other.put(1)).toMatchObject({ code: 'saved' });
  }
  for (let i = 0; i < 510; i++) await others[0].send('card_update', card('update'));
  expect(await others[0].send('card_update', card('update'))).toMatchObject({ code: 'limit' });
  expect(await own.send('card_update', card('update'))).toMatchObject({ code: 'sent' });
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
});

test('the proof goes only to the phone, without a sound and at most five times a day', async () => {
  const own = phone();
  const { token } = own.addresses.alert!;
  expect(await ask_proof(token)).toEqual({ status: 200, code: 'asked' });
  const [push] = apple.pushes;
  expect(push).toMatchObject({
    token,
    headers: {
      'apns-topic': APP,
      'apns-push-type': 'alert',
      'apns-collapse-id': 'rs-phone-proof',
      'apns-expiration': String(now / 1000 + 86400),
    },
  });
  expect(push.body).toEqual({
    aps: {
      alert: { title: 'Regular Staff', body: 'This iPhone can get notifications.' },
      'interruption-level': 'passive',
    },
    proof: expect.any(String),
  });
  expect(await own.put(1, { proof: push.body.proof })).toMatchObject({ code: 'saved' });
  // A question that Apple does not take does not count.
  apple.answer = { status: 503, reason: 'ServiceUnavailable' };
  for (let i = 0; i < 6; i++) expect(await ask_proof(token)).toMatchObject({ code: 'unavailable' });
  apple.answer = { status: 200 };
  for (let i = 0; i < 4; i++) expect(await ask_proof(token)).toMatchObject({ code: 'asked' });
  apple.pushes = [];
  expect(await ask_proof(token)).toEqual({ status: 429, code: 'limit', retry_after: 43200 });
  expect(apple.pushes).toEqual([]);
  now += DAY / 2;
  expect(await ask_proof(token)).toMatchObject({ code: 'asked' });
  expect(await call('POST', '/v1/proofs', null, { token: 'xyz' })).toMatchObject({ status: 400 });
  services.proof_key = undefined;
  expect(await ask_proof(secret())).toMatchObject({ code: 'unavailable' });
  expect(await phone().put(1)).toMatchObject({ code: 'unavailable' });
});

test('many questions with invented tokens hold back no message and leave nothing', async () => {
  await answer_within(2000);
  const own = phone();
  await own.put(1);
  await ask_health();
  apple.answer = BAD_TOKEN;
  await ask_proof(secret());
  expect(rows("SELECT * FROM counts WHERE subject LIKE 'proof:%'")).toEqual([]);
  apple.answer = 'silent';
  const open = Array.from({ length: 10 }, () => ask_proof(secret()));
  await vi.waitFor(() => expect(apple.pushes).toHaveLength(11));
  apple.answer = { status: 200 };
  expect(await ask_proof(secret())).toEqual({ status: 503, code: 'unavailable' });
  expect(apple.pushes).toHaveLength(11);
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  // Health, proofs and messages each have their own connection.
  expect(apple.opened).toBe(3);
  await Promise.all(open);
  // Their pushes can still arrive, so they count.
  expect(rows("SELECT total FROM counts WHERE subject LIKE 'proof:%'")).toHaveLength(10);
  // The silent connection was replaced and not lost, so nobody waits.
  const replaced = Date.now();
  expect(await ask_proof(secret())).toMatchObject({ code: 'asked' });
  expect(Date.now() - replaced).toBeLessThan(900);

  // After three refused proofs, one network waits. Its next question reaches nobody and counts nowhere.
  const refused = async (from: string) => {
    apple.answer = BAD_TOKEN;
    const answer = await ask_proof(secret(), from);
    apple.answer = { status: 200 };
    return answer;
  };
  const later = (retry_after: number) => ({ status: 503, code: 'unavailable', retry_after });
  const [stranger, real] = ['203.0.113.7', '203.0.113.8'];
  for (let i = 0; i < 3; i++) expect(await refused(stranger)).toMatchObject({ status: 503 });
  now += 1000;
  const before = [rows('SELECT total_changes()'), apple.pushes.length];
  expect(await refused(stranger)).toEqual(later(599));
  expect([rows('SELECT total_changes()'), apple.pushes.length]).toEqual(before);
  // The front keeps the wait and counts it down. Another copy of the front hears the same.
  const asks = vi.spyOn(services, 'proof_wait');
  now += 1000;
  expect(await refused(stranger)).toEqual(later(598));
  expect(asks).not.toHaveBeenCalled();
  const kept = services.kept;
  services.kept = new KeptAnswers();
  expect(await refused(stranger)).toEqual(later(598));
  expect(asks).toHaveBeenCalledTimes(1);
  refused_requests = 'sender';
  expect(await refused(real)).toEqual({ status: 429, code: 'limit', retry_after: 60 });
  expect(asks).toHaveBeenCalledTimes(1);
  refused_requests = null;
  services.kept = kept;
  now -= 1000;
  // Meanwhile another phone gets its proof, and a message goes out at once.
  expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  // It is no full stop, and after an hour nothing is left.
  now += 599_000;
  await refused(stranger);
  expect(await refused(stranger)).toEqual(later(600));
  now += 600_000;
  expect(await ask_proof(secret(), stranger)).toMatchObject({ code: 'asked' });
  expect(await ask_proof(secret(), stranger)).toEqual(later(600));
  now += 59 * 60_000;
  for (let i = 0; i < 3; i++) expect((await refused(stranger)).retry_after).toBeUndefined();
  now += 2 * 3600_000;

  // A wide network of many small ones waits after 30, and only one minute.
  const small = (i: number) => `2001:db8:1:${i.toString(16)}::1`;
  for (let i = 0; i < 30; i++) {
    expect((await refused(small(i))).retry_after, `refusal ${i}`).toBeUndefined();
    now += 30_000;
  }
  now -= 29_000;
  expect(await ask_proof(secret(), small(99))).toEqual(later(59));
  expect(await ask_proof(secret(), '2001:db8:2:1::1')).toMatchObject({ code: 'asked' });
  now += 59_000;
  expect(await ask_proof(secret(), small(99))).toMatchObject({ code: 'asked' });
  now += 2 * 3600_000;

  // Many refusals from everywhere: ten a minute go to Apple, and the others hear some minutes.
  for (let i = 0; i < 20; i++) await refused(`198.51.100.${i}`);
  const { retry_after } = await ask_proof(secret(), real);
  expect(retry_after).toBeGreaterThanOrEqual(120);
  expect(retry_after).toBeLessThan(300);
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  now += 60_000;
  const minute = await Promise.all(
    Array.from({ length: 12 }, (_, i) => ask_proof(secret(), `192.0.2.${i}`)),
  );
  expect(minute.filter(({ code }) => code === 'asked')).toHaveLength(10);
  now += 10 * 60_000;
  for (let i = 0; i < 11; i++)
    expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });

  // One lost connection costs a proof one second. More of them in a row cost more, and messages nothing.
  const lose = async () => {
    const lost = [...apple.sessions];
    for (const session of lost) session.destroy();
    await vi.waitFor(() => expect(apple.sessions.size).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
  await lose();
  const began = Date.now();
  expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });
  expect(Date.now() - began).toBeGreaterThan(900);
  expect(Date.now() - began).toBeLessThan(1900);
  await lose();
  now += 1000;
  await refused(real);
  await lose();
  expect(await ask_proof(secret(), real)).toEqual(later(2));
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  now += 2000;
  expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });
  // Apple says goodbye while a question is open. The wait starts at once, and not again at the end.
  const goodbye = async () => {
    apple.delay = 600;
    apple.answer = BAD_TOKEN;
    const open = ask_proof(secret(), '203.0.113.50');
    const pushes = apple.pushes.length;
    await vi.waitFor(() => expect(apple.pushes).toHaveLength(pushes + 1));
    // Only the open question gets the refusal.
    apple.delay = 0;
    apple.answer = { status: 200 };
    for (const session of apple.sessions) session.goaway();
    await new Promise((resolve) => setTimeout(resolve, 100));
    // An object, so that the caller does not wait for the open question.
    return { open };
  };
  const first = await goodbye();
  const since = Date.now();
  expect(await own.send('alert', alert())).toMatchObject({ code: 'sent' });
  expect(Date.now() - since, 'a message').toBeLessThan(200);
  expect(await refused('203.0.113.51')).toMatchObject({ status: 503 });
  expect(Date.now() - since, 'the first proof').toBeGreaterThan(900);
  await first.open;
  now += 1000;
  const second = await goodbye();
  expect(await ask_proof(secret(), real)).toEqual(later(2));
  await second.open;
  expect(await ask_proof(secret(), real)).toEqual(later(2));
  now += 2000;
  expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });
  // It never becomes more than five minutes.
  for (let i = 0; i < 10; i++) {
    now += 300_000;
    await refused(`203.0.113.${100 + i}`);
    await lose();
  }
  expect(await ask_proof(secret(), real)).toEqual(later(300));
  now += 300_000;
  expect(await ask_proof(secret(), real)).toMatchObject({ code: 'asked' });
}, 20_000);

test('a card number has the same limit at the service and at the home', async () => {
  const own = phone();
  await own.put(1);
  const most = now + DAY;
  const start = (generation: number) => own.send('card_start', card('start', { generation }));
  expect(await start(most + 1)).toEqual({ status: 400, code: 'bad_request' });
  expect(await start(Number.MAX_SAFE_INTEGER)).toMatchObject({ code: 'bad_request' });
  expect(await start(most)).toMatchObject({ code: 'sent' });
  expect([most, most + 1].map((number) => is_possible_generation(number, now / 1000))).toEqual([
    true,
    false,
  ]);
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
  // Apple has the message, so the home must not send it again.
  apple.answer = { status: 200 };
  now += DAY;
  sqlite.exec("CREATE TRIGGER full BEFORE UPDATE ON passes BEGIN SELECT RAISE(ABORT, 'full'); END");
  expect(await own.send('alert', alert()), 'the database fails').toEqual({
    status: 200,
    code: 'sent',
  });
});

test('one sign-in serves for 50 minutes, or until Apple calls it too old after 20', async () => {
  const own = phone();
  await own.put(1);
  const sign_in = async () => {
    await own.send('alert', alert());
    return apple.pushes.at(-1)!.headers.authorization;
  };
  const first = await sign_in();
  now += 49 * 60_000;
  expect(await sign_in(), 'after 49 minutes').toBe(first);
  now += 60_000;
  const second = await sign_in();
  expect(second, 'after 50 minutes').not.toBe(first);

  apple.answer = { status: 403, reason: 'ExpiredProviderToken' };
  now += 19 * 60_000;
  await sign_in();
  expect(await sign_in(), 'too old after 19 minutes').toBe(second);
  now += 60_000;
  await sign_in();
  expect(await sign_in(), 'too old after 20 minutes').not.toBe(second);
});

test('health tells apart the database, the sender, the key and Apple', async () => {
  const good = {
    database: true,
    sender: true,
    apple: true,
    sends: true,
    pauses: true,
    proofs: true,
  };
  const apple_answers = { [APP]: 'BadDeviceToken', [CARD]: 'BadDeviceToken' };
  expect(await ask_health()).toEqual({ status: 200, code: 'ok', ...good, apple_answers });
  apple.answer = { status: 403, reason: 'InvalidProviderToken' };
  // The answer of Apple holds for five minutes, so nobody can use the page to flood Apple.
  expect(await ask_health()).toMatchObject({ status: 200 });
  now += 5 * 60_000;
  expect(await ask_health()).toMatchObject({
    status: 503,
    code: 'bad',
    apple: false,
    apple_answers: { [APP]: 'InvalidProviderToken' },
  });
  await stop(sender);
  expect(await ask_health()).toMatchObject({ code: 'bad', sender: false });
  const own = phone();
  await own.put(1);
  expect(await own.send('alert', alert())).toEqual({ status: 503, code: 'unavailable' });
  await start_sender('');
  expect(await ask_health()).toMatchObject({
    code: 'bad',
    sender: true,
    apple_answers: { [APP]: 'NoKey', [CARD]: 'NoKey' },
  });
  services.proof_key = undefined;
  expect(await ask_health()).toMatchObject({ code: 'bad', proofs: false });
  sqlite.exec('DROP TABLE addresses');
  expect(await ask_health()).toMatchObject({ code: 'bad', database: false });
  // Many requests in one minute write one line.
  now += DAY;
  vi.mocked(console.warn).mockClear();
  for (const minute of [1, 2]) {
    for (let i = 0; i < 5; i++)
      expect(await own.send('alert', alert())).toEqual({ status: 503, code: 'unavailable' });
    expect(vi.mocked(console.warn).mock.calls).toHaveLength(minute);
    now += 60_000;
  }
});

test('the front starts the sender from its text, and again for a new version or after a stop', async () => {
  let child: ChildProcess | undefined;
  // The start is not asynchronous, so the ports are chosen before it.
  const ports = [
    await free_loopback_port(),
    await free_loopback_port(),
    await free_loopback_port(),
  ];
  let port = 0;
  let starts = 0;
  const requests: string[] = [];
  const stored = new Map<string, string>();
  const container = {
    get running() {
      return child !== undefined;
    },
    start({ entrypoint, env }: { entrypoint: string[]; env: Record<string, string> }) {
      port = ports[starts++]!;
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
  const host = (version: string) =>
    new Host({ container, storage }, { VERSION: { id: version }, DB: services.database });
  const ask = async (at: Host, path = '/health') =>
    at.fetch(new Request(`http://sender${path}`, { method: 'POST', body: '["topic"]' }));
  try {
    const first = host('1');
    const answers = await Promise.all([ask(first), ask(first)]);
    expect(await answers[0].json()).toMatchObject({
      sender: true,
      apple_answers: { [APP]: 'NoKey' },
    });
    expect(starts).toBe(1);
    await ask(host('1'));
    expect(starts).toBe(1);
    const second = host('2');
    expect((await ask(second)).status).toBe(200);
    expect(starts).toBe(2);
    await container.destroy();
    expect((await ask(second, '/send')).status).toBe(200);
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

test('the front replaces a sender that runs and does not answer', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
  // The real time limit of a request does not follow the test clock.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const end = new AbortController();
    setTimeout(() => end.abort(), ms);
    return end.signal;
  });
  const did: string[] = [];
  let silent = true;
  const container = {
    running: false,
    start: () => void (did.push('start'), (container.running = true)),
    destroy: async () => void (did.push('destroy'), (container.running = false)),
    setInactivityTimeout: async () => {},
    getTcpPort: () => ({
      fetch: (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          if (!silent) return resolve(Response.json({ status: 200 }));
          init!.signal!.addEventListener('abort', () => reject(new Error('timeout')));
        }),
    }),
  };
  const stored = new Map<string, string>();
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: string) => void stored.set(key, value),
  };
  class Host extends ContainerHost {
    protected readonly source = '';
  }
  const host = new Host({ container, storage }, { VERSION: { id: '1' }, DB: services.database });
  /** Moves the clock until the answer is there. */
  const finished = async <Result>(answer: Promise<Result>): Promise<Result> => {
    let waits = true;
    void answer.finally(() => (waits = false));
    while (waits) {
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return answer;
  };
  const ask = async () => {
    const request = new Request('http://sender/send', { method: 'POST', body: '{}' });
    const answer = await finished(host.fetch(request));
    const { status, reason } = (await answer.json().catch(() => ({}))) as {
      status?: number;
      reason?: string;
    };
    return reason ?? status;
  };
  try {
    // The first start can take minutes, because it loads the image. Apple surely got nothing, so
    // the questions of a phone do not count.
    expect(await ask()).toBe('NotStarted');
    services.send = sender_of({
      idFromName: () => '',
      get: () => ({ fetch: (url, init) => host.fetch(new Request(url, init)) }),
    }).send;
    expect(await finished(ask_proof(secret()))).toEqual({ status: 503, code: 'unavailable' });
    expect(rows("SELECT * FROM counts WHERE subject LIKE 'proof:%'")).toEqual([]);
    expect(did).toEqual(['start']);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await ask()).toBe('NotStarted');
    expect(did.splice(0)).toEqual(['start', 'destroy']);
    silent = false;
    expect(await ask()).toBe(200);
    silent = true;
    // The first request finds out, and the next one asks if the sender is ready.
    expect([await ask(), await ask()]).toEqual([undefined, 'NotStarted']);
    expect(did).toEqual(['start', 'destroy']);
    silent = false;
    expect(await ask()).toBe(200);
    expect(did).toEqual(['start', 'destroy', 'start']);
  } finally {
    vi.useRealTimers();
  }
});

test('the daily job forgets old counts, unused passes and old marks of deleted passes', async () => {
  const [used, unused, deleted] = [phone(), phone(), phone()];
  for (const own of [used, unused, deleted]) await own.put(1);
  await deleted.remove();
  now += 89 * DAY;
  // A phone that was quiet for a long time still has its pass.
  await used.send('alert', alert());
  await clean_up(services.database, now);
  expect(count('passes')).toBe(3);
  now += 2 * DAY;
  await clean_up(services.database, now);
  expect(rows('SELECT id FROM passes')).toEqual([{ id: used.id }]);
  expect([count('addresses'), count('counts')]).toEqual([3, 0]);
  // Nothing is left of the unused pass, so its phone makes a new one.
  expect(await unused.put(2)).toEqual({ status: 410, code: 'deleted' });
});

test('the pass requests of a network count together, and only a proven phone has a total of new passes', async () => {
  expect(networks_of('203.0.113.7')).toEqual({ near: '203.0.113.7', wide: null });
  for (const address of ['2001:db8::1', '2001:0DB8:0:0:ffff::', '2001:db8:0:0:1:2:3:4'])
    expect(networks_of(address)).toEqual({ near: '2001:db8:0:0', wide: '2001:db8:0' });
  const request = new Request(`https://push.example/v1/passes/${pass_id()}`, {
    method: 'DELETE',
    headers: { 'cf-connecting-ip': '2001:db8:1:2::3' },
  });
  await respond(request, services, now);
  const asked = { near: '2001:db8:1:2', wide: '2001:db8:1' };
  expect(asked_networks).toEqual([
    ['all', asked],
    ['passes', asked],
  ]);
  // Neither the database nor the sender hears of a refused request.
  const real = services;
  const limit = { status: 429, code: 'limit', retry_after: 60 };
  const silent = async () => Promise.reject(new Error('It must not be asked.'));
  services = { ...real, database: null!, send: silent, health: silent };
  refused_requests = 'all';
  for (const [method, path] of [
    ['GET', '/health'],
    ['GET', '/other'],
    ['POST', '/v1/send'],
    ['POST', '/v1/proofs'],
  ])
    expect(await call(method, path), path).toEqual(limit);
  refused_requests = 'passes';
  expect(await phone().put(1)).toEqual(limit);
  expect(await phone().remove()).toEqual(limit);
  expect(await ask_proof(secret())).toEqual(limit);
  expect(await call('GET', '/other')).toMatchObject({ status: 404 });
  services = real;
  refused_requests = null;

  // The front keeps the waits of at most 1,000 networks and drops the oldest first.
  const { waits } = services.kept;
  for (let i = 0; i < 1000; i++) await waits.keep(`${i}`, 60, now);
  await waits.keep('0', 90, now);
  await waits.keep('new', 60, now);
  const left = (names: string[]) => Promise.all(names.map((name) => waits.left(name, now)));
  expect(await left(['0', '1', '2', '999', 'new'])).toEqual([90, 0, 60, 60, 60]);
  // Any request clears the ones that ended.
  now += 60_000;
  await call('GET', '/other');
  now -= 60_000;
  expect(await left(['0', '2', 'new'])).toEqual([90, 0, 0]);

  // Requests of strangers store no pass, and they use up no limit of new passes.
  sqlite.prepare('INSERT INTO counts VALUES(?, ?, ?)').run('2027-01-10', 'new passes', 20_000);
  for (let i = 0; i < 60; i++) {
    expect(await phone().remove()).toEqual({ status: 200, code: 'deleted' });
    expect(await phone().put(1, { proof: secret() })).toMatchObject({ code: 'proof_needed' });
  }
  expect(count('passes')).toBe(0);
  const own = phone();
  expect(await own.put(1)).toMatchObject({ code: 'saved' });
  const again = () => {
    const other = phone();
    other.addresses.alert!.token = own.addresses.alert!.token;
    return other;
  };
  for (let i = 0; i < 49; i++) await again().put(1);
  now += 1000;
  expect(await again().put(1)).toEqual({ status: 429, code: 'limit', retry_after: 43199 });
  // Renewals have a limit of their own.
  for (let i = 2; i <= 201; i++) expect(await own.put(i)).toMatchObject({ code: 'saved' });
  expect(await own.put(202)).toEqual({ status: 429, code: 'limit', retry_after: 43199 });
  expect(await phone().put(1)).toMatchObject({ code: 'saved' });
  now += DAY;
  expect(await again().put(1)).toMatchObject({ code: 'saved' });
});

test('one connection serves many messages, and a lost or silent one is replaced', async () => {
  // The home must hear that Apple is silent before it stops waiting.
  expect(ANSWER_MS, 'the limit of the real service').toBeLessThan(APNS_TIMEOUT_SECONDS * 1000);
  await answer_within(2000);
  const own = phone();
  await own.put(1);
  await own.send('alert', alert());
  await own.send('alert', alert());
  expect(apple.opened, 'two messages').toBe(1);

  for (const session of apple.sessions) session.destroy();
  await vi.waitFor(async () =>
    expect(await own.send('alert', alert()), 'after a lost connection').toMatchObject({
      code: 'sent',
    }),
  );
  expect(apple.opened, 'after a lost connection').toBe(2);

  const before = apple.pushes.length;
  apple.answer = 'silent';
  const silent = own.send('alert', alert());
  await vi.waitFor(() => expect(apple.pushes).toHaveLength(before + 1));
  apple.answer = { status: 200 };
  apple.delay = 1500;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const slow = own.send('card_start', card('start'));
  expect(await silent, 'the silent message').toEqual({ status: 503, code: 'unavailable' });
  apple.delay = 0;
  // New messages do not wait for the old connection.
  expect(await own.send('alert', alert()), 'the next message').toMatchObject({ code: 'sent' });
  expect(apple.opened, 'after a silent answer').toBe(3);
  expect(await slow, 'a slow message on the old connection').toEqual({ status: 200, code: 'sent' });
}, 20_000);

test('the state of the service shows a fault after two minutes, also for many requests at once', async () => {
  let reads = 0;
  let sender_ok = true;
  let end = () => {};
  const object = new HeldHealth();
  // The object of the sender holds the state, and the front keeps it once more.
  const health = vi.fn(async () => {
    const at = now;
    return object.get(at, async () => {
      reads++;
      await new Promise<void>((resolve) => (end = resolve));
      const ok = { apple: {}, apple_ok: true, sends_ok: sender_ok };
      return read_health(services.database, PROOF_KEY, async () => ok, at);
    });
  });
  services.health = health;
  const finish = vi.spyOn(services, 'finish');
  const state = () => call('GET', '/health');
  const many = Array.from({ length: 20 }, state);
  await vi.waitFor(() => expect(finish).toHaveBeenCalledTimes(20));
  end();
  for (const one of await Promise.all(many)) expect(one).toMatchObject({ code: 'ok' });
  expect([health.mock.calls.length, reads]).toEqual([1, 1]);
  sender_ok = false;
  now += 59_999;
  // This copy asks just before the object reads again, so it keeps the old state longest.
  services.kept = new KeptAnswers();
  expect(await state()).toMatchObject({ code: 'ok' });
  now += 59_999;
  expect(await state()).toMatchObject({ code: 'ok' });
  expect([health.mock.calls.length, reads]).toEqual([2, 1]);
  now += 1;
  const bad = state();
  await vi.waitFor(() => expect(reads).toBe(2));
  end();
  expect(await bad).toMatchObject({ code: 'bad', sends: false });
  // It keeps a bad answer too, and that needs no place in the limit.
  services.health = async () => Promise.reject(new Error('off'));
  refused_requests = 'sender';
  expect(await state()).toMatchObject({ code: 'bad', sends: false });
  now += 60_000;
  expect(await state()).toEqual({ status: 429, code: 'limit', retry_after: 60 });
  refused_requests = null;
  expect(await state()).toMatchObject({ code: 'bad', database: true, sender: false });
});

test('the sender of a home and this service understand each other', async () => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
    url.startsWith('https://push.example')
      ? respond(new Request(url, { ...init, redirect: 'follow' }), services, now)
      : real_fetch(url, init),
  );
  const own = phone();
  await own.put(1);
  const message_key = secret();
  const home = new ServiceSender('https://push.example');
  const seconds = Math.floor(now / 1000);
  const device = {
    device_id: 'd_example',
    device_token: own.addresses.alert!.address,
    bundle_id: APP,
    environment: 'production' as const,
    registration_version: 1,
    updated_at: seconds,
    message_key,
    address_scheme: null,
  };
  const edge = {
    subject_kind: 'ticket',
    subject_id: 't_example',
    notification_type: 'awaiting_reply',
    generation: 1,
  };
  const send = (change: Partial<NotificationIntent>) =>
    home.send(
      {
        edge,
        device,
        attempts: 0,
        created_at: seconds,
        intent: {
          title: 'Wren',
          body: 'The plan is ready.',
          route: '/#/workspace/t_example',
          tag: 'panels-ticket-t_example',
          reply: null,
          ...change,
        },
      },
      { server_url: 'https://home.example', now: seconds },
    );
  expect(await send({})).toMatchObject({ delivered: true });
  const push = apple.pushes[0];
  expect(push.token).toBe(own.addresses.alert!.token);
  const { text } = open_alert(message_key, String(push.body.sealed));
  expect(JSON.parse(text).aps.alert).toEqual({ title: 'Wren', body: 'The plan is ready.' });
  // An alarm of any length fits after the cut of the home.
  expect(await send({ body: 'Long alarm. '.repeat(500) })).toMatchObject({ delivered: true });
  const tag = failed_reply_tag(randomUUID());
  expect(await send({ tag })).toMatchObject({ delivered: true });
  expect(apple.pushes.at(-1)!.headers['apns-collapse-id']).toBe(tag);

  // The examples that the home and the app share, one for each size.
  const file = new URL('../../ios/RegularStaffTests/Fixtures/locked-alerts.json', import.meta.url);
  const examples = Array.from(
    readFileSync(file, 'utf8').matchAll(/"sealed": ?"([^"]+)"/g),
    ([, example]) => example,
  );
  expect(examples.map(({ length }) => length).sort()).toEqual([1404, 2772, 3772]);
  for (const example of examples) {
    const answer = await own.send('alert', alert({ sealed: example }));
    expect(answer, `an example of ${example.length}`).toMatchObject({ code: 'sent' });
    expect(apple.pushes.at(-1)!.body.sealed).toBe(example);
  }

  for (const kind of ['start', 'update', 'end'] as const) {
    const plan = { kind, token: '', content: { count: 2, skipped: 1 }, generation: now };
    const { address: token } = own.addresses[kind === 'start' ? 'card_start' : 'card_update']!;
    const activity = { token, bundle_id: APP, environment: 'production' as const, message_key };
    // The service refuses a field that it does not know, so the title stays at home.
    const titled = { ...plan, content: { ...plan.content, arrivedTitle: 'Wren' } };
    expect(
      await home.send_live_activity({ ...activity, plan: titled }, { now: seconds }),
      kind,
    ).toMatchObject({ delivered: true });
    const card_push = apple.pushes.at(-1)!;
    const direct = JSON.parse(live_activity_payload(plan, seconds).toString());
    // The phone ends a card of a pass that it does not have.
    if (kind === 'start') direct.aps.attributes.pass = own.id;
    expect(card_push.body, kind).toEqual(direct);
    expect(card_push.headers, kind).toMatchObject({
      'apns-topic': CARD,
      'apns-push-type': 'liveactivity',
      'apns-expiration': String(seconds + 3600),
    });
  }
  const dead_at = now + 1000;
  apple.answer = { status: 410, reason: 'Unregistered', timestamp: dead_at };
  const dead = { delivered: false, dead_token: true };
  expect(await send({})).toMatchObject({ ...dead, invalidated_at_ms: dead_at });
  expect(await send({})).toMatchObject({ ...dead, invalidated_at_ms: null });
});
