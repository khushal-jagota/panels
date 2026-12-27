import { expect, test } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { create, fixture, now, propose } from '../tests/ticket_fixture.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { capture_conversation_attention } from './attention.ts';
import { register_device } from './apns_data.ts';
import type { NotificationIntent } from './contracts.ts';
import { initialize_notifications, register_subscription, set_preference } from './data.ts';
import { desktop_notification_streams, type DesktopNotification } from './desktop_streams.ts';
import { NotificationLoop } from './runtime.ts';

test('the delivery pass hands each allowed notification to every device once, also an urgent message behind an unread one', async () => {
  const database = fixture();
  database.write((sql) => initialize_notifications(sql, now));
  const loop = new NotificationLoop({
    database,
    clock: new TestClock(new Date(now * 1000).toISOString()),
    canonical_origin: null,
    adapter: { send: async () => ({ delivered: true }) },
    apns_adapter: null,
  });
  const received: DesktopNotification[] = [];
  const stop = desktop_notification_streams(database).listen((item) => received.push(item));

  const allowed = propose(database, create(database), 'A proposal');
  await loop.poll_once();
  await loop.poll_once();
  expect(received).toEqual([
    {
      title: 'Test ticket',
      body: expect.stringContaining('is ready for your review'),
      route: `/#/workspace/${allowed.id}`,
      tag: `panels-ticket-${allowed.id}`,
    },
  ]);

  database.write((sql) => set_preference(sql, 'tickets', 'awaiting_approval', false, now));
  propose(database, create(database), 'Another proposal');
  await loop.poll_once();
  expect(received).toHaveLength(1);
  stop();
  await urgent_messages_reach_every_device_once();
});

async function urgent_messages_reach_every_device_once() {
  let producer: SignalPublicationCoordinator | undefined;
  const f = setup({ database: { commitSteps: [(tx) => producer?.finalize_signal(tx)] } });
  const { database, core, store } = f;
  producer = new SignalPublicationCoordinator({
    database,
    require_runtime_ownership: () => {},
    published: (tx, id, attention) => capture_conversation_attention(tx, id, now, attention),
  });
  producer.bind_runtime((id) => core.runtime_turn(id));
  producer.initialize();
  await f.start();
  database.write((sql) => {
    initialize_notifications(sql, now);
    sql.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [
      CHIEF_AGENT_KEY,
      'core',
    ]);
    register_subscription(sql, { endpoint: 'https://push.invalid/', p256dh: 'p', auth: 'a', now });
    register_device(sql, {
      device_token: 'ab',
      bundle_id: 'test.invalid',
      environment: 'development',
      now,
    });
  });
  const shown = { browser: [] as unknown[], iphone: [] as unknown[], mac: [] as unknown[] };
  const row = (intent: NotificationIntent) => [intent.body, intent.urgent === true];
  const loop = new NotificationLoop({
    database,
    clock: new TestClock(new Date(now * 1000).toISOString()),
    canonical_origin: 'https://home.invalid',
    adapter: {
      send: async (_subscription, intent) => {
        shown.browser.push(row(intent));
        return { delivered: true };
      },
    },
    apns_adapter: {
      reaches: () => true,
      send: async ({ intent }) => {
        shown.iphone.push(row(intent));
        return { delivered: true };
      },
      send_live_activity: async () => ({ delivered: true }),
      close() {},
    },
  });
  const stop = desktop_notification_streams(database).listen((item) => shown.mac.push(item.body));
  const choose = (subject: string, type: string, enabled: boolean) =>
    database.write((sql) => set_preference(sql, subject, type, enabled, now));
  const expect_shown = async (...rows: [string, boolean][]) => {
    await loop.poll_once();
    expect(shown).toEqual({ browser: rows, iphone: rows, mac: rows.map(([body]) => body) });
    for (const device of Object.values(shown)) device.length = 0;
  };
  const say = (text: string, urgent = false) =>
    core.record_message_to_owner('core', text_message_content(text), {
      sender_label: 'The Boss',
      sender: { kind: 'chief', id: 'chief' },
      recipient: { kind: 'owner', id: 'owner' },
      urgent,
    });
  try {
    await say('First');
    await expect_shown(['First', false]);
    await say('Disk is full', true);
    await expect_shown(['Disk is full', true]);
    await say('Second disk is full', true);
    await expect_shown(['Second disk is full', true]);
    await say('Later');
    await expect_shown();

    store.advance_owner_read_through_sequence('core', 4);
    choose('chief', 'awaiting_reply', false);
    await say('Normal, and off');
    await expect_shown();
    await say('Urgent, and normal is off', true);
    await expect_shown(['Urgent, and normal is off', true]);

    store.advance_owner_read_through_sequence('core', 6);
    choose('chief', 'awaiting_reply', true);
    choose('urgent', 'urgent_message', false);
    await say('Acts as normal', true);
    await expect_shown(['Acts as normal', false]);
    await say('Behind an unread one', true);
    await expect_shown();
    // Turning the switch on does not replay it, also when the conversation changes.
    choose('urgent', 'urgent_message', true);
    database.write((sql) =>
      sql.run("INSERT INTO conversation_background_tasks VALUES('core','task','Task')"),
    );
    await expect_shown();
  } finally {
    stop();
    await core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
}
