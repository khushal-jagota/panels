import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea, type AreaServices } from '../core/authority/register.ts';
import { raise_backup_integrity_alarm } from '../environments/backup/integrity_alarm.ts';
import type { UpdateAttempt } from '../environments/updates/contracts.ts';
import { notify_update_failure } from '../environments/updates/failure_notice.ts';
import { run_watchdog } from '../stalls/watchdog.ts';
import { create, fixture, fixture_path, now, propose } from '../tests/ticket_fixture.ts';
import { read_phones, register_device } from './apns_data.ts';
import type { APNsConfig, APNsResult } from './contracts.ts';
import { initialize_notifications } from './data.ts';
import * as cards from './live_activity_data.ts';
import { open_phone_sender } from './phone_sender.ts';
import { push_refused_reply } from './refused_replies.ts';
import { routes } from './routes.ts';
import { NotificationLoop } from './runtime.ts';
import { open_alert } from './testing/open_alert.ts';

const ADDRESS = 'a1'.repeat(32);
const KEY = 'b2'.repeat(32);
const ORIGIN = 'https://home.example.invalid';
const phone = {
  device_token: ADDRESS,
  bundle_id: 'test.invalid',
  environment: 'production' as const,
};
interface Sent {
  authorization: string | undefined;
  raw: string;
  body: Record<string, unknown>;
}
let sent: Sent[] = [];
let answer: { status: number; body: string };
const say = (status: number, body: object) => (answer = { status, body: JSON.stringify(body) });
/** Stands in for push_service/. */
const service = createServer((request, response) => {
  let raw = '';
  request.on('data', (chunk) => (raw += chunk));
  request.on('end', () => {
    expect(`${request.method} ${request.url}`).toBe('POST /v1/send');
    sent.push({ authorization: request.headers.authorization, raw, body: JSON.parse(raw) });
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
  });
});
let url = '';
const folder = mkdtempSync(join(tmpdir(), 'panels-service-sender-'));
beforeEach(async () => {
  sent = [];
  say(200, { code: 'sent' });
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/`;
});
afterEach(async () => {
  await new Promise((done) => service.close(done));
  rmSync(folder, { recursive: true, force: true });
});
const home = (push_service_url = url, apns: APNsConfig | null = null) => ({
  apns,
  push_service_url,
  trusted_ingress_canonical_origin: ORIGIN,
});
function start(message_key: string | null = KEY) {
  const database = fixture();
  database.write((sql) => {
    initialize_notifications(sql, now);
    register_device(sql, { ...phone, message_key, client_device_id: 'iphone', now });
  });
  const sender = open_phone_sender(home())!;
  const loop = new NotificationLoop({
    database,
    clock: new TestClock(new Date(now * 1000).toISOString()),
    canonical_origin: ORIGIN,
    adapter: { send: async () => ({ delivered: true }) },
    apns_adapter: sender,
  });
  return { database, sender, loop };
}
/** The one alert that the service got. It must hold no word that only the phone can read. */
function opened(...words: string[]) {
  expect(sent).toHaveLength(1);
  const { authorization, raw, body } = sent.pop()!;
  expect(authorization).toBe(`Bearer ${ADDRESS}`);
  expect(Object.keys(body).sort()).toEqual([
    'expires_at',
    'kind',
    'replace_id',
    'sealed',
    'urgent',
  ]);
  const { text, bytes } = open_alert(KEY, String(body.sealed));
  for (const word of [...words, ORIGIN]) expect(text).toContain(word);
  for (const word of [...words, ORIGIN, KEY, 'panels-']) expect(raw).not.toContain(word);
  return { body, bytes, alert: JSON.parse(text) };
}

// Risk: a kind of notification skips the service way, or sends its words open.
test('alerts, urgent alerts and refused replies reach the service with every word locked', async () => {
  const { database, loop } = start();
  propose(database, create(database, { title: 'Lavender plan' }), 'A proposal');
  await loop.poll_once();
  const plain = opened('Lavender plan', 'is ready for your review');
  expect(plain.body).toMatchObject({ kind: 'alert', urgent: false, expires_at: now + 300 });
  expect(plain.body.replace_id).toMatch(/^[0-9a-f]{64}$/);

  propose(database, create(database, { title: 'Juniper plan' }), 'A proposal');
  database.write((sql) =>
    sql.run(
      "UPDATE notification_attention_edges SET context_json=json_set(COALESCE(context_json,'{}'),'$.urgent_message','x')",
    ),
  );
  await loop.poll_once();
  const urgent = opened('Juniper plan');
  expect(urgent.body.urgent).toBe(true);
  expect(urgent.body.replace_id).not.toBe(plain.body.replace_id);

  database.write((sql) => {
    sql.run(
      `INSERT INTO messages(message_order,message_id,conversation_id,recipient_kind,recipient_id,target,state,attempt_id,payload,settled_at)
      VALUES(9,'reply-one','c_one','chief','chief','{}','refused','one',?,?)`,
      [
        JSON.stringify({ notification_reply: { name: 'Marigold', device_id: 'iphone' } }),
        now * 1000,
      ],
    );
    push_refused_reply(sql, 9);
  });
  await loop.poll_once();
  const refused = opened('Reply not delivered', 'Marigold');
  expect(refused.body.replace_id).toBe('reply-failed-reply-one');
  expect(refused.alert.failed_reply_conversation).toBe('c_one');
});

test('the stall, backup and update alarms reach the service, also with a very long text', async () => {
  const { database, sender } = start();
  const transport = {
    web_push: { send: async () => ({ delivered: true }) },
    apns: sender,
    push_origin: ORIGIN,
    message_chief: async () => true,
  };
  const long = 'Größe 👩‍👩‍👧‍👦 "quoted" '.repeat(500);
  database.write((sql) => {
    sql.run('INSERT INTO stall_checker_heartbeat VALUES(1,?)', [now * 1000]);
    sql.run(
      `INSERT INTO stall_findings(finding_key,kind,detail,stalled_since_ms,last_seen_at_ms)
      VALUES('one','vps_save_retrying',?,?,?)`,
      [long, now * 1000, now * 1000],
    );
  });
  const run = await run_watchdog(fixture_path(database), folder, {
    ...transport,
    now_ms: now * 1000,
  });
  expect(run.pushes_delivered).toBe(1);
  const stalled = opened('work stalled', 'a conversation save keeps failing', 'Größe');
  expect(stalled.bytes).toBe(2800);
  // The cut ends on a complete character and uses the space that there is.
  expect(stalled.alert.aps.alert.body).toMatch(/(Größe|👩‍👩‍👧‍👦|"quoted"|"quoted|[a-zöß" ])…$/u);
  expect(Buffer.byteLength(JSON.stringify(stalled.alert))).toBeGreaterThan(2740);

  await raise_backup_integrity_alarm(fixture_path(database), transport, now * 1000);
  opened('backup failed', 'integrity check');

  await notify_update_failure(database, home(), { detail: `Quince ${long}` } as UpdateAttempt);
  expect(opened('update failed', 'Quince').bytes).toBe(2800);
});

test('a card sends only its numbers for a start, an update and an end', async () => {
  const { sender } = start();
  const content = { count: 3, skipped: 1, arrivedTitle: 'Lavender plan' };
  for (const kind of ['start', 'update', 'end'] as const)
    await sender.send_live_activity(
      {
        token: ADDRESS,
        bundle_id: phone.bundle_id,
        environment: phone.environment,
        message_key: KEY,
        plan: { kind, token: ADDRESS, content, generation: 7 },
      },
      { now },
    );
  expect(sent.map(({ body }) => body)).toEqual(
    ['start', 'update', 'end'].map((kind) => ({
      kind,
      count: 3,
      skipped: 1,
      generation: 7,
      at: now,
    })),
  );
});

test('each answer of the service keeps, retries or removes the phone', async () => {
  const { database, sender, loop } = start();
  const push = (): Promise<APNsResult> =>
    sender.send_live_activity(
      {
        token: ADDRESS,
        bundle_id: phone.bundle_id,
        environment: phone.environment,
        message_key: KEY,
        plan: { kind: 'update', token: ADDRESS, content: { count: 1, skipped: 0 }, generation: 1 },
      },
      { now },
    );
  say(429, { code: 'limit', retry_after: 3600 });
  expect(await push()).toMatchObject({ delivered: false, retry_after: 3600 });
  expect((await push()).retryable).toBeUndefined();
  say(503, { code: 'unavailable', retry_after: 90 });
  expect(await push()).toMatchObject({ retryable: true, retry_after: 90 });
  say(400, { code: 'bad_request' });
  expect(await push()).toMatchObject({ malformed: true });
  // Only the word of the service removes a phone. A proxy can answer 410 too.
  answer = { status: 410, body: '<html>' };
  expect(await push()).toMatchObject({ delivered: false, retryable: true });
  expect((await push()).dead_token).toBeUndefined();

  const attempts = () =>
    database.read((sql) =>
      sql.all('SELECT status,attempts FROM notification_apns_deliveries ORDER BY rowid'),
    );
  propose(database, create(database), 'A proposal');
  say(503, { code: 'unavailable' });
  await loop.poll_once();
  expect(attempts()).toEqual([{ status: 'retry', attempts: 1 }]);
  propose(database, create(database), 'A proposal');
  say(410, { code: 'gone', invalidated_at_ms: (now - 60) * 1000 });
  await loop.poll_once();
  // Apple named a time before the phone registered, so the phone stays.
  expect(database.read(read_phones)).toHaveLength(1);
  propose(database, create(database), 'A proposal');
  say(410, { code: 'gone' });
  await loop.poll_once();
  expect(database.read(read_phones)).toEqual([]);
});

test('a malformed update waits for a change of Review, and a malformed end stops', () => {
  const { database } = start();
  const waits = [{ key: 'a', title: 'a', skipped: false }];
  database.write((sql) => {
    cards.register_live_activity(
      sql,
      phone,
      {
        push_to_start_token: ADDRESS,
        update_token: ADDRESS,
        registration_version: 1,
        revision: 1,
        observed_generation: 5,
        activities: [{ id: 'one', generation: 5, state: 'active' }],
        selected_activity_id: 'one',
      },
      now,
    );
    const { device_id } = cards.live_activity_devices(sql)[0]!;
    const plan = cards.reserve_live_activity(sql, device_id, waits, now)!;
    cards.finish_live_activity(sql, plan, { delivered: false, malformed: true }, now);
    expect(cards.reserve_live_activity(sql, device_id, waits, now + 100)).toBeNull();
    expect(
      cards.reserve_live_activity(
        sql,
        device_id,
        [...waits, { ...waits[0]!, key: 'b' }],
        now + 100,
      ),
    ).toMatchObject({ plan: { kind: 'update' } });
    sql.run('UPDATE notification_live_activities SET pending_attempt_id=NULL');
    const end = cards.reserve_live_activity(sql, device_id, [], now + 200)!;
    expect(end.plan.kind).toBe('end');
    cards.finish_live_activity(sql, end, { delivered: false, malformed: true }, now + 200);
    expect(cards.reserve_live_activity(sql, device_id, [], now + 300)).toBeNull();
    expect(cards.live_activity_devices(sql)[0]).toMatchObject({
      update_token: null,
      push_to_start_token: ADDRESS,
    });
  });
});

test('a home sends only through a way that it has', async () => {
  const direct: APNsConfig = {
    key_path: '/none',
    key_id: 'k',
    team_id: 't',
    bundle_ids: ['test.invalid'],
  };
  const ways = (config: ReturnType<typeof home>) => {
    const sender = open_phone_sender(config);
    return [null, KEY].map((message_key) => sender?.reaches({ message_key }) ?? false);
  };
  expect(ways(home())).toEqual([false, true]);
  expect(ways(home('', direct))).toEqual([true, false]);
  expect(ways(home(url, direct))).toEqual([true, true]);
  expect(open_phone_sender(home(''))).toBeNull();
  expect(open_phone_sender({ ...home(), trusted_ingress_canonical_origin: null })).toBeNull();
  expect(loadConfig('/none', {}).push_service_url).toBe('https://push.regularstaff.com');
  expect(loadConfig('/none', { PLAN_TEST_MODE: '1' }).push_service_url).toBe('');
  // An emptied line in the settings file turns the service off, also after a server move.
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'config.yaml');
  for (const line of ['push_service_url:', "push_service_url: ''"]) {
    writeFileSync(file, line + '\n');
    const settings = loadConfig(file, {});
    expect(settings.push_service_url).toBe('');
    expect(settings.moved_settings.settings.push_service_url).toBe('');
  }

  // An open Apple token never goes to the service.
  const { database, loop } = start(null);
  propose(database, create(database), 'A proposal');
  await loop.poll_once();
  expect(sent).toEqual([]);

  const app = Fastify();
  const config: Record<string, unknown> = {
    db_path: '/unused/db.sqlite',
    trusted_ingress_provider: 'test',
    ...home(),
  };
  app.decorateRequest('authenticatedOwner', true);
  registerArea(app, { prefix: '/api', routes }, {
    database,
    clock: new TestClock(new Date(now * 1000).toISOString()),
    config,
  } as unknown as AreaServices);
  /** No answer of the home gives the key back. */
  const call = async (options: { method?: 'PUT'; url: string; payload?: object }) => {
    const response = await app.inject(options);
    expect(response.body).not.toContain(KEY);
    return response;
  };
  const register = async (payload: object) =>
    (await call({ method: 'PUT', url: '/api/notifications/apns/devices', payload })).statusCode;
  const iphone_push = async () =>
    (await call({ url: '/api/notifications/settings' })).json().iphone_push;
  try {
    expect(await iphone_push()).toBe('service');
    expect(await register(phone)).toBe(503);
    expect(await register({ ...phone, message_key: 'short' })).toBe(400);
    expect(await register({ ...phone, message_key: KEY })).toBe(200);
    expect(database.read(read_phones)).toMatchObject([{ device_token: ADDRESS, message_key: KEY }]);
    const report = {
      ...phone,
      registration_version: 2,
      revision: 1,
      observed_generation: 0,
      activities: [],
      selected_activity_id: null,
      push_to_start_token: ADDRESS,
    };
    const url = '/api/notifications/apns/live-activity';
    expect((await call({ method: 'PUT', url, payload: report })).statusCode).toBe(200);
    expect((await call({ url: `${url}/history` })).json().events).toHaveLength(1);
    expect(await iphone_push()).toBe('service');
    config.push_service_url = '';
    expect(await iphone_push()).toBe('off');
    expect(await register({ ...phone, message_key: KEY })).toBe(503);
    config.apns = direct;
    expect(await iphone_push()).toBe('direct');
    expect(await register({ ...phone, message_key: KEY })).toBe(503);
    expect(await register({ ...phone, device_token: 'ab12' })).toBe(200);
  } finally {
    await app.close();
  }
});

test('an alarm can read the phones of a database from before the message keys', () => {
  const database = fixture();
  database.write((sql) => {
    sql.run('ALTER TABLE notification_apns_devices DROP COLUMN message_key');
    sql.run(
      `INSERT INTO notification_apns_devices(device_id,owner_id,device_token,bundle_id,environment,registration_version,created_at,updated_at)
      VALUES('d_old','owner','ab12','test.invalid','production',1,?,?)`,
      [now, now],
    );
  });
  expect(database.read(read_phones)).toMatchObject([{ device_token: 'ab12', message_key: null }]);
});
