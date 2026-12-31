import { IN_PROCESS_REQUEST_CONTEXT } from '../core/authority/identity.ts';
import { CHIEF, type Principal } from '../core/contracts.ts';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import Fastify from 'fastify';
import { fixture, create, propose, accept } from '../tests/ticket_fixture.ts';
import { TestClock } from '../core/clock.ts';
import { registerArea, type AreaServices } from '../core/authority/register.ts';
import { live_activity_payload } from './payload.ts';
import { plan_live_activity, read_review_cards } from './live_activity.ts';
import {
  LIVE_ACTIVITY_LIFETIME_SECONDS,
  LIVE_ACTIVITY_HISTORY_SECONDS,
  LIVE_ACTIVITY_HISTORY_LIMIT,
} from './config.ts';
import type {
  ActivityDeviceState,
  APNsResult,
  LiveActivityReport,
  LiveActivityReservation,
} from './contracts.ts';
import * as data from './live_activity_data.ts';
import * as apns_data from './apns_data.ts';
import { initialize_notifications } from './data.ts';
import { NotificationLoop } from './runtime.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { production_notification_delivery } from '../lifecycle/background.ts';
import type { BackgroundCompositionContext } from '../lifecycle/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { routes } from './routes.ts';

const card = (key: string, title = key, skipped = false) => ({ key, title, skipped });
const running = (last_cards: string[] | null, started_at = 1000): ActivityDeviceState => ({
  push_to_start_token: 'aa',
  update_token: 'bb',
  started_at,
  last_cards,
  generation: 1,
  state_version: 1,
  phase: 'active',
  can_start: false,
  pending_attempt_id: null,
  last_attempt_at: null,
  next_attempt_at: null,
});
const device = {
  device_token: 'ab12',
  bundle_id: 'com.example.panels',
  environment: 'production' as const,
};
function setup(with_navigation = false) {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  let attached = false;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => {
        if (attached) navigation!.navigationCommitStep(tx);
      },
    ],
  });
  if (with_navigation) {
    database.write((tx) => {
      tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'activity-test',0)");
    });
    producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
    producer.bind_runtime(() => null);
    producer.initialize();
    navigation = createSignalNavigationRuntime(producer);
    navigation.attach();
    attached = true;
  }
  database.write((sql) => {
    apns_data.register_device(sql, { ...device, now: 10 });
    initialize_notifications(sql, 10);
  });
  let revision = 0;
  const report = (extra: LiveActivityReport = {}, now = 1000) =>
    database.write((sql) =>
      data.register_live_activity(
        sql,
        device,
        {
          push_to_start_token: 'cc',
          registration_version: 1,
          revision: ++revision,
          observed_generation: 0,
          activities: [],
          selected_activity_id: null,
          update_token: null,
          ...extra,
        },
        now,
      ),
    );
  const row = () => database.read((sql) => data.live_activity_devices(sql)[0]!);
  const reserve = (cards = [card('a')], now = 1000) =>
    database.write((sql) => data.reserve_live_activity(sql, row().device_id, cards, now));
  const finish = (
    r: LiveActivityReservation,
    result: APNsResult = { delivered: true, status: 200 },
    now = 1000,
  ) => database.write((sql) => data.finish_live_activity(sql, r, result, now));
  const active = (generation: number, token = 'dd', id = 'activity-new') =>
    report({
      observed_generation: generation,
      activities: [{ id, generation, state: 'active' }],
      selected_activity_id: id,
      update_token: token,
    });
  return { database, report, row, reserve, finish, active, navigation };
}

test('updates follow card identity even when the count stays unchanged', () => {
  const [a, b, c] = [card('a'), card('b'), card('c', '[Third card](/files/third.html)')];
  expect(plan_live_activity(running(['a', 'b']), [a, b], 2000)).toBeNull();
  expect(plan_live_activity(running(['a', 'b']), [b, c], 2000)).toMatchObject({
    kind: 'update',
    content: { count: 2, arrivedTitle: 'Third card' },
  });
  expect(plan_live_activity(running(['a', 'b']), [a], 2000)).toMatchObject({
    kind: 'update',
    content: { count: 1 },
  });
  expect(plan_live_activity(running(null), [a], 2000)).toMatchObject({ content: { count: 1 } });
});

// Risk: a skip on any device changes no card key, so an activity that compared keys only kept
// calling skipped cards new.
test('a skip or a newer part updates the activity though the same cards wait', () => {
  const skipped = card('b', 'Second', true);
  expect(plan_live_activity(running(['a', 'b']), [card('a'), skipped], 2000)).toEqual(
    expect.objectContaining({ kind: 'update', content: { count: 2, skipped: 1 } }),
  );
  expect(plan_live_activity(running(['a', 'b:skipped']), [card('a'), skipped], 2000)).toBeNull();
  expect(
    plan_live_activity(running(['a', 'b:skipped']), [card('a'), card('b', 'Second')], 2000),
  ).toMatchObject({ kind: 'update', content: { count: 2, skipped: 0, arrivedTitle: 'Second' } });
  expect(
    plan_live_activity(running(['a']), [card('a'), card('c', 'Skipped', true)], 2000)!.content,
  ).toEqual({ count: 2, skipped: 1 });
});

test('after a refusal a card waits as long as the answer says, and its end only for its own answer', () => {
  const waiting = { ...running(['a']), last_attempt_at: 1000, next_attempt_at: 5000 };
  expect(plan_live_activity(waiting, [card('b')], 1100)).toBeNull();
  expect(plan_live_activity(waiting, [card('b')], 5000)).toMatchObject({ kind: 'update' });
  expect(plan_live_activity(waiting, [], 1100)).toMatchObject({ kind: 'end' });

  const f = setup();
  f.report();
  const refused = f.reserve()!;
  f.finish(refused, { delivered: false, status: 429, retry_after: 4000 });
  f.report({ observed_generation: refused.generation }, 1100);
  expect(f.reserve([card('a')], 1200)).toBeNull();
  // The limit belongs to one token, so a new token does not wait.
  f.report({ observed_generation: refused.generation, push_to_start_token: 'c1' }, 1200);
  expect(f.reserve([card('a')], 1200)).toMatchObject({ plan: { kind: 'start', token: 'c1' } });

  // A refused update does not hold back the end. The end waits only when its own answer says so.
  const h = setup();
  h.active(5);
  h.finish(
    h.reserve([card('a')], 1100)!,
    { delivered: false, status: 429, retry_after: 9000 },
    1100,
  );
  const fault = h.reserve([], 1200)!;
  expect(fault.plan.kind).toBe('end');
  h.finish(fault, { delivered: false, status: 503, retryable: true }, 1200);
  const full = h.reserve([], 1260)!;
  expect(full, 'a fault without a time').toMatchObject({ plan: { kind: 'end' } });
  h.finish(full, { delivered: false, status: 503, retryable: true, retry_after: 4000 }, 1260);
  expect(h.reserve([], 5259)).toBeNull();
  expect(h.reserve([card('b')], 5259)).toBeNull();
  expect(h.reserve([], 5260)).toMatchObject({ plan: { kind: 'end' } });

  // The service can never accept a malformed push. An update waits for a change of Review.
  const g = setup();
  const malformed = { delivered: false, malformed: true };
  g.active(5);
  g.finish(g.reserve([card('a')], 1100)!, malformed, 1100);
  expect(g.reserve([card('a')], 1200), 'malformed, no change').toBeNull();
  const changed = g.reserve([card('a'), card('b')], 1200)!;
  expect(changed, 'malformed, a change').toMatchObject({ plan: { kind: 'update' } });
  g.finish(changed, { delivered: true, status: 200 }, 1200);
  const end = g.reserve([], 1300)!;
  expect(end.plan.kind).toBe('end');
  g.finish(end, malformed, 1300);
  expect(g.reserve([], 1400), 'malformed end').toBeNull();
  // Only the token of that card is gone, so a later card can start.
  expect(g.row()).toMatchObject({ update_token: null, push_to_start_token: 'cc' });
});

test('empty Review ends, aging ends before replacement, and an unreported phone never starts', () => {
  expect(plan_live_activity(running(['a']), [], 2000)).toMatchObject({
    kind: 'end',
    content: { count: 0 },
  });
  expect(
    plan_live_activity(running(['a']), [card('a')], 1000 + LIVE_ACTIVITY_LIFETIME_SECONDS),
  ).toMatchObject({ kind: 'end' });
  const none: ActivityDeviceState = {
    ...running(null),
    update_token: null,
    started_at: null,
    phase: 'clear',
    can_start: true,
  };
  expect(plan_live_activity(none, [], 5000)).toBeNull();
  expect(plan_live_activity(none, [card('a')], 5000)).toMatchObject({ kind: 'start' });
  expect(
    plan_live_activity({ ...none, phase: 'unknown', can_start: false }, [card('a')], 5000),
  ).toBeNull();
});

test('payloads share native content, require one soundless start alert, and dismiss ends immediately', () => {
  const shared = JSON.parse(
    readFileSync(
      new URL('../../ios/RegularStaffTests/Fixtures/review-live-activity.json', import.meta.url),
      'utf8',
    ),
  );
  const update = plan_live_activity(
    running(['a', 'b:skipped', 'c']),
    [card('a'), card('b', 'b', true), card('c'), card('d', shared.update.arrivedTitle)],
    2000,
  )!;
  expect(JSON.parse(live_activity_payload(update, 2000).toString()).aps).toEqual({
    timestamp: 2000,
    event: 'update',
    'content-state': shared.update,
  });
  const end = plan_live_activity(running(['a']), [], 2000)!;
  expect(JSON.parse(live_activity_payload(end, 2000).toString()).aps).toEqual({
    timestamp: 2000,
    event: 'end',
    'content-state': shared.clear,
    'dismissal-date': 1999,
  });
  const start = { ...update, kind: 'start' as const, generation: 2000000 };
  const aps = JSON.parse(live_activity_payload(start, 2000).toString()).aps;
  expect(aps).toMatchObject({
    event: 'start',
    'attributes-type': 'ReviewActivityAttributes',
    attributes: { generation: 2000000 },
    alert: { title: 'Review', body: 'Ready to review.' },
    'input-push-token': 1,
  });
  expect(aps.alert).not.toHaveProperty('sound');
});

test('accepted and timed-out starts remain outstanding until a fresh report acknowledges their generation', () => {
  for (const result of [
    { delivered: true, status: 200 },
    { delivered: false, failure_category: 'timeout' as const },
  ]) {
    const f = setup();
    f.report();
    const start = f.reserve()!;
    expect(f.reserve([card('a')], 2000)).toBeNull();
    f.report({ observed_generation: start.generation }); // The in-flight start cannot be cleared.
    expect(f.row().phase).toBe('starting');
    f.finish(start, result);
    expect(f.reserve([card('a')], 1000 + 16 * 60)).toBeNull();
    f.report(); // An older empty snapshot cannot acknowledge this start.
    expect(f.row().phase).toBe('starting');
    f.report({ observed_generation: start.generation }, 3000);
    expect(f.reserve([card('a')], 3000)?.plan.kind).toBe('start');
  }
});

test('end acceptance waits for phone removal, and a retained card blocks replacement', () => {
  const f = setup();
  f.report();
  const start = f.reserve()!;
  f.finish(start);
  f.active(start.generation);
  const end = f.reserve([], 2000)!;
  expect(end.plan.kind).toBe('end');
  f.finish(end, undefined, 2000);
  expect(f.row().phase).toBe('ending');
  f.report(
    {
      observed_generation: start.generation,
      activities: [{ id: 'activity-new', generation: start.generation, state: 'ended' }],
    },
    2100,
  );
  const retry = f.reserve([card('a')], 2200)!;
  expect(retry.plan.kind).toBe('end');
  f.finish(retry, undefined, 2200);
  f.report({ observed_generation: start.generation }, 2300);
  expect(f.reserve([], 2300)).toBeNull();
  expect(f.reserve([card('a')], 2300)?.plan.kind).toBe('start');
});

test('late success and dead-token results for start, update, and end preserve a newer phone token and cards', () => {
  const f = setup();
  f.report();
  let reservation = f.reserve()!;
  for (const kind of ['start', 'update', 'end'] as const) {
    expect(reservation.plan.kind).toBe(kind);
    f.active(reservation.generation, 'ee');
    f.report({
      observed_generation: reservation.generation,
      activities: [{ id: 'activity-new', generation: reservation.generation, state: 'active' }],
      selected_activity_id: 'activity-new',
      update_token: null,
    });
    expect(f.row().update_token).toBe('ee');

    const before = f.row();
    f.finish(reservation, { delivered: false, dead_token: true, status: 410 }, 1100);
    f.finish(reservation, { delivered: true, status: 200 }, 1101);
    expect(f.row()).toMatchObject({
      generation: before.generation,
      phase: before.phase,
      update_token: 'ee',
      last_cards: before.last_cards,
      state_version: before.state_version,
    });
    if (kind === 'start') reservation = f.reserve([card('b')], 1200)!;
    if (kind === 'update') reservation = f.reserve([], 1400)!;
  }
});

test('a late older or legacy activity report revokes clear permission until the phone removes it', () => {
  const f = setup();
  f.report();
  const start = f.reserve()!;
  f.finish(start);
  f.report({ observed_generation: start.generation });
  expect(f.row().can_start).toBe(true);
  for (const generation of [start.generation - 1, null]) {
    f.report({
      observed_generation: start.generation,
      activities: [{ id: 'older', generation, state: 'active' }],
      selected_activity_id: 'older',
      update_token: 'dd',
    });
    expect(f.row().can_start).toBe(false);
    expect(f.reserve([card('a')], 2000)).toBeNull();
    f.report({ observed_generation: start.generation });
  }
});

test('production startup marks interrupted pushes unknown and unblocks reports without blindly restarting', async () => {
  const f = setup();
  f.report();
  const start = f.reserve()!;
  const service = production_notification_delivery({
    database: f.database,
    clock: new TestClock(new Date(2000 * 1000).toISOString()),
    changes: new ChangeSignal(),
    config: { apns: null, tick_seconds: 60, trusted_ingress_canonical_origin: null },
  } as unknown as BackgroundCompositionContext);
  service.start();
  try {
    expect(f.row()).toMatchObject({ phase: 'starting', pending_attempt_id: null });
    expect(f.reserve([card('a')], 2000)).toBeNull();
    expect(f.database.read(data.live_activity_history)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'start',
          outcome: 'unknown',
          failure_category: 'server_restart',
        }),
      ]),
    );
    f.active(start.generation);
    expect(f.reserve([], 2100)?.plan.kind).toBe('end');
  } finally {
    await service.close({ deadline: performance.now() / 1000 + 5 });
    await service.settled();
  }
});

test('report revisions and registration versions reject reversed old requests; legacy reports cannot authorize starts', () => {
  const f = setup();
  const legacy = f.database.write((sql) =>
    data.register_live_activity(sql, device, { push_to_start_token: 'cc' }, 100),
  );
  expect(legacy.applied).toBe(false);
  expect(f.reserve()).toBeNull();
  f.report({ revision: 20 });
  const start = f.reserve()!;
  f.finish(start);
  f.active(start.generation);
  f.report({
    revision: 30,
    observed_generation: start.generation,
    activities: [{ id: 'new', generation: start.generation, state: 'active' }],
    selected_activity_id: 'new',
    update_token: 'ee',
  });
  expect(f.report({ revision: 29 }).applied).toBe(false);
  expect(f.row().update_token).toBe('ee');
  const version = f.database.write((sql) =>
    apns_data.register_device(sql, { ...device, now: 3000 }),
  );
  expect(version).toBe(2);
  expect(f.report({ revision: 100 }).applied).toBe(false);
  expect(f.row().update_token).toBe('ee');
  f.report({ registration_version: 2, revision: 1, observed_generation: start.generation }, 3000);
  expect(f.row()).toMatchObject({ phase: 'clear', can_start: true, update_token: null });
  f.database.write((sql) => data.register_live_activity(sql, device, { update_token: 'ff' }, 3100));
  expect(f.row().update_token).toBeNull();
});

test('diagnostics retain push outcomes and inventories without token values, bounded by age and count', () => {
  const f = setup();
  f.report();
  const start = f.reserve()!;
  f.finish(start, { delivered: false, failure_category: 'timeout' }, 1010);
  const history = JSON.stringify(f.database.read(data.live_activity_history));
  expect(history).toContain('timeout');
  expect(history).toContain('report');
  for (const token of ['ab12', 'cc', 'dd', 'update_token', 'push_to_start_token', 'device_token'])
    expect(history).not.toContain(JSON.stringify(token));
  f.database.write((sql) => {
    sql.run(
      `INSERT INTO notification_live_activity_events(device_id,generation,kind,occurred_at,count,outcome,registration_version) VALUES ('old',0,'end',0,0,'accepted',1)`,
    );
    sql.run(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?) INSERT INTO notification_live_activity_events(device_id,generation,kind,occurred_at,count,outcome,registration_version) SELECT 'bounded',0,'end',?,0,'accepted',1 FROM seq`,
      [LIVE_ACTIVITY_HISTORY_LIMIT + 1, 2000],
    );
  });
  f.report({}, 2000);
  expect(
    f.database.read(
      (sql) =>
        sql.get<{ n: number }>('SELECT count(*) AS n FROM notification_live_activity_events')!.n,
    ),
  ).toBe(LIVE_ACTIVITY_HISTORY_LIMIT);
  f.report({}, LIVE_ACTIVITY_HISTORY_SECONDS + 3000);
  expect(
    f.database.read((sql) => sql.all('SELECT * FROM notification_live_activity_events')),
  ).toHaveLength(1);
});

test('runtime reserves before the async adapter, sends the waiting card count, ends when Review clears, and leaves out a phone without a way', async () => {
  const began = performance.now();
  const f = setup(true);
  f.report();
  const ticket = propose(
    f.database,
    create(f.database, { settle_kickoff: false, stated_ceiling: 'needs_what_changes' }),
    'Proposal',
  );
  const clock = new TestClock(new Date(1000 * 1000).toISOString());
  let release!: (result: APNsResult) => void;
  let dispatched!: () => void;
  const started = new Promise<void>((resolve) => (dispatched = resolve));
  const payloads: Record<string, unknown>[] = [];
  let reachable = false;
  const loop = new NotificationLoop({
    database: f.database,
    clock,
    canonical_origin: null,
    adapter: { send: async () => ({ delivered: true }) },
    apns_adapter: {
      reaches: () => reachable,
      send: async () => ({ delivered: true }),
      close() {},
      send_live_activity: async (push) => {
        payloads.push(JSON.parse(live_activity_payload(push.plan, 1000).toString()).aps);
        expect(f.row().pending_attempt_id).not.toBeNull();
        dispatched();
        return payloads.length === 1
          ? new Promise<APNsResult>((resolve) => (release = resolve))
          : { delivered: true, status: 200 };
      },
    },
  });
  // A phone without a way gets no attempt, and its card comes when the way comes back.
  await loop.poll_once();
  expect(f.row()).toMatchObject({ phase: 'clear', last_attempt_at: null });
  reachable = true;
  const polling = loop.poll_once();
  await started;
  const count = f.database.read((sql) => read_review_cards(sql)!.length);
  expect(payloads[0]!['content-state']).toEqual({ count, skipped: 0 });
  expect(count).toBeGreaterThan(0);
  const generation = f.row().generation;
  f.active(generation, 'ee');
  release({ delivered: true, status: 200 });
  await polling;
  expect(f.row().update_token).toBe('ee');
  f.active(generation, 'ff');
  const history = f.database.read(data.live_activity_history) as Array<{
    event_id: number;
    kind: string;
    has_update_token: number | null;
  }>;
  const completed = history.find((e) => e.kind === 'start_result')!;
  expect(
    history
      .filter((e) => e.kind === 'report' && e.has_update_token === 1)
      .some((e) => e.event_id < completed.event_id),
  ).toBe(true);
  expect(
    history
      .filter((e) => e.kind === 'report' && e.has_update_token === 1)
      .some((e) => e.event_id > completed.event_id),
  ).toBe(true);
  accept(f.database, ticket, ticket.pending_proposal!.field);
  clock.set(new Date(1200 * 1000).toISOString());
  reachable = false;
  await loop.poll_once();
  expect(payloads).toHaveLength(1);
  reachable = true;
  await loop.poll_once();
  expect(payloads.at(-1)).toMatchObject({
    event: 'end',
    'content-state': { count: 0, skipped: 0 },
  });
  f.report({ observed_generation: generation }, 1300);
  expect(f.row().phase).toBe('clear');
  clock.set(new Date(1400 * 1000).toISOString());
  await loop.poll_once();
  expect(payloads).toHaveLength(2);
  console.info(
    'Live Activity trace: ' +
      JSON.stringify({ payloads, events: f.database.read(data.live_activity_history) }),
  );
  f.navigation!.close();
  console.info(
    `Live Activity runtime SQLite/adapter boundary: ${(performance.now() - began).toFixed(1)} ms`,
  );
});

test('HTTP reports require the new inventory contract and only the owner and Chief can read device history', async () => {
  const f = setup();
  const app = Fastify();
  let agent: Principal | undefined;
  app.decorateRequest('authenticatedOwner', false);
  app.addHook('onRequest', async (request) => {
    if (agent)
      Object.assign(request.raw, {
        [IN_PROCESS_REQUEST_CONTEXT]: { principal: agent, conversationId: null },
      });
    (request as typeof request & { authenticatedOwner: boolean }).authenticatedOwner =
      request.headers['x-test-owner'] === 'yes';
  });
  registerArea(app, { prefix: '/api', routes }, {
    database: f.database,
    clock: new TestClock('2026-12-03T00:00:00Z'),
    config: {
      db_path: '/unused/db.sqlite',
      trusted_ingress_provider: 'test',
      apns: { bundle_ids: [device.bundle_id] },
      trusted_ingress_canonical_origin: 'https://test.invalid',
    },
  } as unknown as AreaServices);
  try {
    const registration = await app.inject({
      method: 'PUT',
      url: '/api/notifications/apns/devices',
      headers: { 'x-test-owner': 'yes' },
      payload: device,
    });
    expect(registration.statusCode).toBe(200);
    expect(registration.json().registration_version).toBe(2);
    const report = await app.inject({
      method: 'PUT',
      url: '/api/notifications/apns/live-activity',
      headers: { 'x-test-owner': 'yes' },
      payload: {
        ...device,
        registration_version: 2,
        revision: 1,
        observed_generation: 0,
        activities: [],
        selected_activity_id: null,
        update_token: null,
        push_to_start_token: 'cc',
      },
    });
    expect(report.statusCode).toBe(200);
    expect(report.json()).toMatchObject({ applied: true, generation: 0 });
    const pending = await app.inject({
      method: 'PUT',
      url: '/api/notifications/apns/live-activity',
      headers: { 'x-test-owner': 'yes' },
      payload: {
        ...device,
        registration_version: 2,
        revision: 2,
        observed_generation: 0,
        activities: [{ id: 'pending', generation: 0, state: 'pending' }],
        selected_activity_id: 'pending',
        update_token: null,
      },
    });
    expect(pending.statusCode).toBe(200);
    expect(f.row().can_start).toBe(false);
    const incomplete = await app.inject({
      method: 'PUT',
      url: '/api/notifications/apns/live-activity',
      headers: { 'x-test-owner': 'yes' },
      payload: { ...device, activities: [] },
    });
    expect(incomplete.statusCode).toBe(400);
    const url = '/api/notifications/apns/live-activity/history';
    for (const caller of [undefined, { kind: 'manager', id: 'm' }] as const) {
      agent = caller;
      const denied = await app.inject({ url });
      expect(denied.statusCode).toBe(400);
      expect(denied.json().code).toBe('agent_forbidden');
    }
    agent = CHIEF;
    const chief = await app.inject({ url });
    agent = undefined;
    const history = await app.inject({
      url,
      headers: { 'x-test-owner': 'yes' },
    });
    expect(history.statusCode).toBe(200);
    expect(chief.json()).toEqual(history.json());
    expect(history.json().events[0]).toMatchObject({ kind: 'report', count: 1 });
    expect(history.body).not.toContain(JSON.stringify(device.device_token));
  } finally {
    await app.close();
  }
});

test('a card number that no clock gives starts no card, and a stored one is ignored', () => {
  const { database, report, row, reserve } = setup();
  const now = 2_000_000;
  const most = (now + 24 * 3600) * 1000;
  const huge = (generation: number, state: 'active' | 'dismissed' = 'active') =>
    report(
      {
        observed_generation: generation,
        activities: [{ id: 'other', generation, state }],
        selected_activity_id: 'other',
        update_token: 'dd',
      },
      now,
    );
  expect(huge(Number.MAX_SAFE_INTEGER)).toMatchObject({ applied: true, generation: 0 });
  expect(reserve([card('a')], now)).toBeNull();
  // The app can remember the number after the card is gone, and it then ends each new card.
  expect(report({ observed_generation: most + 1 }, now)).toMatchObject({ generation: 0 });
  expect(reserve([card('a')], now)).toBeNull();
  report({}, now);
  expect(row().can_start).toBe(true);

  database.write((sql) =>
    sql.run('UPDATE notification_live_activities SET generation=?', [Number.MAX_SAFE_INTEGER]),
  );
  expect(reserve([card('a')], now)!.plan).toMatchObject({ kind: 'start', generation: now * 1000 });
  expect(row().generation).toBe(now * 1000);
  database.write((sql) =>
    sql.run('UPDATE notification_live_activities SET generation=?', [Number.MAX_SAFE_INTEGER]),
  );
  // The card of the phone counts, although its number is lower than the stored one.
  expect(huge(now * 1000)).toMatchObject({ applied: true, generation: now * 1000 });
  expect(row()).toMatchObject({ generation: now * 1000, phase: 'active' });
  // A number inside the limit counts, as before.
  huge(most);
  expect(row()).toMatchObject({ generation: most, phase: 'active' });
});
