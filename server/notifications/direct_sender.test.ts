/** A home with an Apple key and phones without a message key, against a stand-in for Apple. */
import { generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerHttp2Session, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { raise_backup_integrity_alarm } from '../environments/backup/integrity_alarm.ts';
import type { UpdateAttempt } from '../environments/updates/contracts.ts';
import { notify_update_failure } from '../environments/updates/failure_notice.ts';
import { production_notification_delivery } from '../lifecycle/background.ts';
import type { BackgroundCompositionContext } from '../lifecycle/contracts.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { open_alarm_transport } from '../stalls/cli.ts';
import { run_watchdog } from '../stalls/watchdog.ts';
import { create, fixture, fixture_path, manager, now, propose } from '../tests/ticket_fixture.ts';
import { register_device } from './apns_data.ts';
import type { LiveActivityReport } from './contracts.ts';
import { initialize_notifications } from './data.ts';
import { register_live_activity } from './live_activity_data.ts';
import { push_refused_reply } from './refused_replies.ts';

const stand_in = vi.hoisted(() => ({ port: 0, ids: 0, headers_arrived: () => {} }));
// The address and the headers stay those of Apple. Only the socket goes to this machine.
vi.mock('node:http2', async (original) => {
  const http2 = await original<typeof import('node:http2')>();
  const net = await import('node:net');
  const connect = (authority: string) => {
    const session = http2.connect(authority, {
      createConnection: () => net.connect(stand_in.port, '127.0.0.1'),
    });
    const request = session.request.bind(session);
    session.request = (...options) =>
      request(...options).once('response', () => stand_in.headers_arrived());
    return session;
  };
  return { ...http2, connect };
});
// The alarms refuse to open a sender in a test. This one reaches only the stand-in.
vi.mock('../conversation/snapshot/environment.ts', async (original) => ({
  ...(await original<object>()),
  backend_io_is_test: () => false,
}));
vi.mock('../core/ids.ts', async (original) => ({
  ...(await original<object>()),
  newId: (prefix: string) => `${prefix}_direct${stand_in.ids++}`,
}));

const [ONE, TWO, START, UPDATE] = ['a1', 'b2', 'c3', 'd4'].map((byte) => byte.repeat(32)) as [
  string,
  string,
  string,
  string,
];
const DEAD = { status: 410, reason: 'Unregistered' };

// Risk: a change for the service way changes what a home with its own key sends, or when.
// The recording was made with the code from before the service way.
test('a home with an Apple key sends each alert, card and alarm byte for byte as recorded', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'panels-direct-sender-'));
  /** Made for this test only. It belongs to no Apple account. */
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key_path = join(folder, 'throwaway.p8');
  writeFileSync(key_path, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const env = {
    REGULAR_STAFF_CONFIG_PATH: join(folder, 'config.yaml'),
    REGULAR_STAFF_APNS_KEY_PATH: key_path,
    REGULAR_STAFF_APNS_KEY_ID: 'TESTKEY',
    REGULAR_STAFF_APNS_TEAM_ID: 'TESTTEAM',
    REGULAR_STAFF_APNS_BUNDLE_IDS: 'app.example',
    REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN: 'owner@example.invalid',
    REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN: 'https://home.example.invalid',
  };
  const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no other service'));
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: now * 1000 });

  /** A signature is never the same twice, so the recording holds what it signs. */
  const signed = (authorization: string) => {
    const [head, claims, signature] = authorization.replace(/^bearer /, '').split('.');
    const how = { key: publicKey, dsaEncoding: 'ieee-p1363' } as const;
    const text = Buffer.from(`${head}.${claims}`);
    expect(verify('sha256', text, how, Buffer.from(signature!, 'base64url'))).toBe(true);
    const read = (part: string) => Buffer.from(part, 'base64url').toString();
    return `bearer ${read(head!)} ${read(claims!)}`;
  };
  type Answer =
    | { status: number; reason?: string; timestamp?: number }
    /** The connection breaks when the home has these headers. */
    | { cut: number }
    | 'lost';
  let answers: Answer[] = [];
  let requests: object[] = [];
  const sessions: ServerHttp2Session[] = [];
  const apple = createServer();
  apple.on('session', (session) => sessions.push(session));
  apple.on('stream', (stream: ServerHttp2Stream, ...rest: unknown[]) => {
    // The names and values as they came, which the types of Node leave out.
    const fields = rest[2] as string[];
    const headers = fields.flatMap((name, at) =>
      at % 2
        ? []
        : [`${name}: ${name === 'authorization' ? signed(fields[at + 1]!) : fields[at + 1]}`],
    );
    const parts: Buffer[] = [];
    stream.on('data', (part: Buffer) => parts.push(part));
    stream.on('error', () => {});
    stream.on('end', () => {
      const connection = sessions.indexOf(stream.session as ServerHttp2Session) + 1;
      const answer = answers.shift() ?? { status: 200 };
      requests.push({ connection, headers, body: Buffer.concat(parts).toString(), answer });
      if (answer === 'lost') return stream.session!.destroy();
      if ('cut' in answer) {
        stand_in.headers_arrived = () => {
          stand_in.headers_arrived = () => {};
          stream.session!.destroy();
        };
        return stream.respond({ ':status': answer.cut });
      }
      const { status, ...detail } = answer;
      stream.respond({ ':status': status });
      stream.end(status === 200 ? '' : JSON.stringify(detail));
    });
  });
  apple.listen(0, '127.0.0.1');
  await once(apple, 'listening');
  stand_in.port = (apple.address() as AddressInfo).port;

  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => navigation?.navigationCommitStep(tx),
    ],
  });
  database.write((tx) =>
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'direct-test',0)"),
  );
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  const signal_navigation = createSignalNavigationRuntime(producer);
  signal_navigation.attach();
  navigation = signal_navigation;

  const phone = (device_token: string, environment: 'production' | 'development') => ({
    device_token,
    bundle_id: 'app.example',
    environment,
  });
  const first = phone(ONE, 'production');
  const second = phone(TWO, 'development');
  const register = (device: typeof first, at: number) =>
    database.write((sql) => {
      register_device(sql, { ...device, client_device_id: device.device_token, now: at });
      // Phones get their alerts in the order of these IDs, which are random.
      sql.run('UPDATE notification_apns_devices SET device_id=device_token');
    });
  database.write((sql) => initialize_notifications(sql, now));
  register(first, now);
  register(second, now);

  const config = loadConfig(undefined, env);
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const changes = new ChangeSignal();
  const context = { database, config, clock, changes } as unknown as BackgroundCompositionContext;
  const delivery = production_notification_delivery(context);
  const recorded: Record<string, object> = {};
  /** What Apple got, and what the home then knows and plans. */
  const record = (step: string) => {
    expect(answers).toEqual([]);
    const home = database.read((sql) => ({
      phones: sql.all('SELECT device_token FROM notification_apns_devices ORDER BY device_token'),
      alerts: sql.all(
        `SELECT subject_id,status,attempts,next_attempt_at,delivered_at,last_error
        FROM notification_apns_deliveries ORDER BY rowid DESC LIMIT 2`,
      ),
      cards: sql.all(
        `SELECT push_to_start_token,update_token,started_at,last_cards_json,generation,phase,last_attempt_at
        FROM notification_live_activities`,
      ),
    }));
    recorded[step] = { requests, home };
    requests = [];
  };
  const pass = async (step: string, seconds: number, ...next: Answer[]) => {
    answers = next;
    clock.set(new Date((now + seconds) * 1000).toISOString());
    vi.setSystemTime((now + seconds) * 1000);
    changes.attention.emit();
    await delivery.settled();
    await new Promise((resolve) => setImmediate(resolve));
    record(step);
  };
  const plan = (title: string, seconds: number) =>
    propose(database, create(database, { title }), 'A proposal', now + seconds);
  let revision = 0;
  const report = (change: LiveActivityReport, seconds: number) =>
    database.write((sql) =>
      register_live_activity(
        sql,
        first,
        {
          push_to_start_token: START,
          update_token: null,
          registration_version: 1,
          revision: ++revision,
          observed_generation: 0,
          activities: [],
          selected_activity_id: null,
          ...change,
        },
        now + seconds,
      ),
    );

  /** Explicit checks, so a new recording cannot accept a lost alert. */
  const check_interrupted_alerts = async (start: number) => {
    type Request = { headers: string[]; body: string };
    type Row = { status: string; attempts: number; next_attempt_at: number };
    const at = async (seconds: number, ...next: Answer[]) => {
      answers = next;
      requests = [];
      clock.set(new Date((now + seconds) * 1000).toISOString());
      vi.setSystemTime((now + seconds) * 1000);
      changes.attention.emit();
      await delivery.settled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(answers).toEqual([]);
      return requests as Request[];
    };
    const row = (id: string, token = TWO) =>
      database.read((sql) =>
        sql.get<Row>(
          'SELECT status,attempts,next_attempt_at FROM notification_apns_deliveries WHERE subject_id=? AND device_id=?',
          [id, token],
        ),
      );
    const alert = async (title: string, seconds: number, ...next: Answer[]) => {
      const id = plan(title, seconds).id;
      return { id, sent: await at(seconds, ...next) };
    };
    /** The headers that must not change, whatever the sign-in is. */
    const lasting = ({ headers, body }: Request) => [
      ...headers.filter((line) => !line.startsWith('authorization: ')),
      body,
    ];

    const saved = await alert('Fennel', start, { status: 200 }, 'lost');
    expect(row(saved.id, ONE)).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(row(saved.id)).toEqual({
      status: 'retry',
      attempts: 1,
      next_attempt_at: now + start + 30,
    });
    expect(await at(start + 29)).toEqual([]);
    const again = await at(start + 30, { status: 200 });
    expect(again.map(lasting)).toEqual([lasting(saved.sent[1]!)]);
    expect(lasting(again[0]!)).toContain(`apns-expiration: ${now + start + 300}`);
    expect(lasting(again[0]!).filter((l) => l.startsWith('apns-collapse-id: '))).toHaveLength(1);
    expect(row(saved.id)).toMatchObject({ status: 'delivered', attempts: 2 });
    expect(await at(start + 90)).toEqual([]);

    const bounded = await alert('Borage', start + 400, { status: 200 }, 'lost');
    expect(await at(start + 430, 'lost')).toHaveLength(1);
    expect(await at(start + 490, 'lost')).toHaveLength(1);
    expect(await at(start + 610, 'lost')).toHaveLength(1);
    expect(row(bounded.id)).toMatchObject({ status: 'failed', attempts: 4 });
    expect(await at(start + 699)).toEqual([]);

    const limited = await alert('Chervil', start + 800, { status: 200 }, 'lost');
    database.write((sql) =>
      sql.run(
        'UPDATE notification_apns_deliveries SET attempts=4 WHERE subject_id=? AND device_id=?',
        [limited.id, TWO],
      ),
    );
    expect(await at(start + 830, 'lost')).toHaveLength(1);
    expect(row(limited.id)).toMatchObject({ status: 'failed', attempts: 5 });

    const refused = await alert('Dill', start + 1200, { status: 200 }, 'lost');
    await at(start + 1230, { status: 403, reason: 'InvalidProviderToken' });
    expect(row(refused.id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect(await at(start + 1290)).toEqual([]);

    const late = await alert('Lovage', start + 1600, { status: 200 }, 'lost');
    expect(await at(start + 1901)).toEqual([]);
    expect(row(late.id)).toMatchObject({ status: 'expired', attempts: 1 });

    const cut = await alert('Savory', start + 2000, { cut: 200 }, { cut: 403 });
    expect(row(cut.id, ONE)).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(row(cut.id)).toMatchObject({ status: 'failed', attempts: 1 });

    const settled_at = (now + start + 2400) * 1000;
    database.write((sql) => {
      sql.run(
        `INSERT INTO messages(message_order,message_id,conversation_id,recipient_kind,recipient_id,target,state,attempt_id,payload,settled_at)
        VALUES(10,'reply-two','c_one','chief','chief','{}','refused','two',?,?)`,
        [JSON.stringify({ notification_reply: { name: 'Marigold', device_id: ONE } }), settled_at],
      );
      push_refused_reply(sql, 10);
    });
    const [reply_lost] = await at(start + 2400, 'lost');
    const [reply_again] = await at(start + 2401, { status: 200 });
    expect(lasting(reply_again!)).toEqual(lasting(reply_lost!));
    expect(await at(start + 2402)).toEqual([]);
  };

  try {
    delivery.start();
    await delivery.settled();
    await new Promise((resolve) => setImmediate(resolve));
    record('nothing waits');

    plan('Lavender “plan” 👩‍👩‍👧‍👦', 1);
    await pass('an alert', 1);

    const writer = manager(database, 'Wren');
    const reply = {
      conversation_id: 'c_one',
      message_id: 'c_one:7',
      recipient_kind: 'manager',
      recipient_id: writer,
    };
    const message = { sender_label: 'Wren', preview: 'The plan is ready.', reply };
    database.write((sql) => {
      sql.run(
        `INSERT INTO notification_attention_edges(subject_kind,subject_id,notification_type,generation,occurred_at,context_json)
        VALUES('manager',?,'awaiting_reply',1,?,?)`,
        [writer, now + 2, JSON.stringify({ urgent_message: 'c_one:7', message })],
      );
      sql.run("INSERT INTO notification_attention_state VALUES('manager',?,'awaiting_reply',1,1)", [
        writer,
      ]);
    });
    await pass('an urgent message with a reply', 2);

    database.write((sql) => {
      sql.run(
        `INSERT INTO messages(message_order,message_id,conversation_id,recipient_kind,recipient_id,target,state,attempt_id,payload,settled_at)
        VALUES(9,'reply-one','c_one','chief','chief','{}','refused','one',?,?)`,
        [
          JSON.stringify({ notification_reply: { name: 'Marigold', device_id: ONE } }),
          (now + 3) * 1000,
        ],
      );
      push_refused_reply(sql, 9);
    });
    await pass('a refused reply, and a fault', 3, { status: 500, reason: 'InternalServerError' });
    await pass('the refused reply again', 4);

    plan('Juniper', 10);
    await pass('two faults of Apple', 10, { status: 503, reason: 'Shutdown' }, 'lost');
    await pass('too early for a retry', 39);
    await pass('the first retry', 40, { status: 429, reason: 'TooManyRequests' });
    await pass('the second retry', 100);

    plan('Quince', 110);
    await pass(
      'answers without a retry',
      110,
      { status: 403, reason: 'InvalidProviderToken' },
      { status: 400, reason: 'BadDeviceToken' },
    );
    plan('Sorrel', 120);
    await pass('a token that was dead before the phone registered', 120, {
      ...DEAD,
      timestamp: (now - 60) * 1000,
    });

    report({}, 200);
    await pass('a card starts', 200);
    const generation = (now + 200) * 1000;
    const shown = (state: 'active' | 'ended', seconds: number) =>
      report(
        {
          observed_generation: generation,
          activities: state === 'ended' ? [] : [{ id: 'one', generation, state }],
          selected_activity_id: state === 'ended' ? null : 'one',
          update_token: state === 'ended' ? null : UPDATE,
        },
        seconds,
      );
    shown('active', 210);
    plan('Tansy', 300);
    await pass(
      'an alert, and a fault for the update of the card',
      300,
      { status: 200 },
      {
        status: 503,
        reason: 'ServiceUnavailable',
      },
    );
    await pass('too early for the card', 359);
    await pass('the card again', 360);
    const old = 200 + 7.5 * 3600;
    await pass('an old card ends after a fault, with a new sign-in', old, 'lost');
    await pass('the end again', old + 60);
    shown('ended', old + 70);
    await pass('the next card has a dead start token', old + 120, {
      ...DEAD,
      timestamp: (now + old) * 1000,
    });
    await pass('no card without a token', old + 180);

    register(second, now + old);
    const alarms = await open_alarm_transport(env, (path) => path);
    const transport = { ...alarms, message_chief: async () => true };
    try {
      const long = 'x'.repeat(5000);
      const at = Date.now();
      database.write((sql) => {
        sql.run('INSERT INTO stall_checker_heartbeat VALUES(1,?)', [at]);
        sql.run(
          `INSERT INTO stall_findings(finding_key,kind,detail,stalled_since_ms,last_seen_at_ms)
          VALUES('one','vps_save_retrying','Größe 7',?,?)`,
          [at, at],
        );
      });
      await run_watchdog(fixture_path(database), folder, { ...transport, now_ms: at });
      record('the stall alarm');
      await raise_backup_integrity_alarm(fixture_path(database), transport, at);
      record('the backup alarm');
      await raise_backup_integrity_alarm(fixture_path(database), transport, at, long);
      record('an alarm that is too long');
      answers = [{ status: 503, reason: 'Shutdown' }];
      await notify_update_failure(database, config, { detail: 'No space.' } as UpdateAttempt);
      record('the update alarm, and a fault');
    } finally {
      await alarms.close();
    }
    // A slow disk adds a line about each slow commit.
    recorded.warnings = warnings.mock.calls
      .map((call) => call.map(String).join(' '))
      .filter((line) => !line.startsWith('slow_task {"kind":"db.commit",'));
    await check_interrupted_alerts(old + 600);
    expect(request).not.toHaveBeenCalled();
    await expect(JSON.stringify(recorded, null, 2) + '\n').toMatchFileSnapshot(
      './testing/direct_requests.json',
    );
  } finally {
    await delivery.close({ deadline: performance.now() + 5000 });
    signal_navigation.close();
    for (const session of sessions) session.destroy();
    apple.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  }
});
