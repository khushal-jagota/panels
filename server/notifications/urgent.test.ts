/** Risk: an urgent message is lost behind an unread one, or notifies twice. */
import { expect, test } from 'vitest';
import { setup } from '../tests/conversation_core_fixture.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { capture_conversation_attention } from './attention.ts';
import { notification_payload } from './apns.ts';
import { pending_deliveries as pending_native, register_device } from './apns_data.ts';
import {
  pending_deliveries,
  queue_deliveries,
  record_delivery_result,
  register_subscription,
  set_preference,
} from './data.ts';
import { notification_payload as web_payload } from './web_push.ts';

const now = 100;
const chief = { kind: 'chief', id: 'chief' } as const;

async function home() {
  let producer: SignalPublicationCoordinator | undefined;
  const f = setup({ database: { commitSteps: [(tx) => producer?.finalize_signal(tx)] } });
  producer = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
    published: (tx, id, attention) => capture_conversation_attention(tx, id, now, attention),
  });
  producer.bind_runtime((id) => f.core.runtime_turn(id));
  producer.initialize();
  await f.start();
  f.database.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [CHIEF_AGENT_KEY, 'core']);
    register_subscription(tx, {
      endpoint: 'https://push.invalid/urgent',
      p256dh: 'synthetic',
      auth: 'synthetic',
      now,
    });
    register_device(tx, {
      device_token: 'ab',
      bundle_id: 'test.invalid',
      environment: 'development',
      now,
    });
  });
  return {
    f,
    say: (text: string, urgent = false) =>
      f.core.record_message_to_owner('core', text_message_content(text), {
        sender_label: 'The Boss',
        sender: chief,
        recipient: { kind: 'owner', id: 'owner' },
        urgent,
      }),
    choose: (subject: string, type: string, enabled: boolean) =>
      f.database.write((tx) => set_preference(tx, subject, type, enabled, now)),
    /** What one pass sends to the browser. The iPhone must get the same. */
    pass: () =>
      f.database.write((tx) => {
        queue_deliveries(tx, now);
        const web = pending_deliveries(tx, now);
        const native = pending_native(tx, now);
        const shown = (rows: typeof web | typeof native) =>
          rows.map(({ intent }) => [intent.body, intent.urgent === true]);
        expect(shown(native)).toEqual(shown(web));
        for (const delivery of web) record_delivery_result(tx, delivery, { delivered: true, now });
        tx.run("UPDATE notification_apns_deliveries SET status='delivered' WHERE status='pending'");
        return shown(web);
      }),
    close: () => f.core.shutdown({ deadline: performance.now() / 1000 + 5 }),
  };
}

test('with both switches on, each urgent message notifies once, also behind unread messages', async () => {
  const h = await home();
  try {
    await h.say('First');
    expect(h.pass()).toEqual([['First', false]]);
    await h.say('Disk is full', true);
    expect(h.pass()).toEqual([['Disk is full', true]]);
    await h.say('Second disk is full', true);
    expect(h.pass()).toEqual([['Second disk is full', true]]);
    await h.say('Later');
    expect(h.pass()).toEqual([]);
    h.f.store.advance_owner_read_through_sequence('core', 4);
    await h.say('Alone and urgent', true);
    expect(h.pass()).toEqual([['Alone and urgent', true]]);
  } finally {
    await h.close();
  }
});

test('urgent messages come through when normal messages are off', async () => {
  const h = await home();
  try {
    h.choose('chief', 'awaiting_reply', false);
    await h.say('Normal');
    expect(h.pass()).toEqual([]);
    await h.say('Urgent', true);
    expect(h.pass()).toEqual([['Urgent', true]]);
  } finally {
    await h.close();
  }
});

test('with the urgent switch off, an urgent message acts as a normal one and is not replayed', async () => {
  const h = await home();
  try {
    h.choose('urgent', 'urgent_message', false);
    await h.say('First', true);
    expect(h.pass()).toEqual([['First', false]]);
    await h.say('Second', true);
    expect(h.pass()).toEqual([]);
    h.choose('urgent', 'urgent_message', true);
    h.f.database.write((tx) =>
      tx.run("INSERT INTO conversation_background_tasks VALUES('core','task','Task')"),
    );
    expect(h.pass()).toEqual([]);
  } finally {
    await h.close();
  }
});

test('only an urgent push is time sensitive on the iPhone and alerts again in the browser', () => {
  const intent = { title: 'The Boss', body: 'Now', route: '/#/chief', tag: 'boss', reply: null };
  const native = (urgent?: boolean) =>
    JSON.parse(notification_payload({ ...intent, urgent }, 'https://home.invalid').toString()).aps;
  expect(native(true)).toMatchObject({ 'interruption-level': 'time-sensitive' });
  expect(native()).not.toHaveProperty('interruption-level');
  expect(JSON.parse(web_payload({ ...intent, urgent: true })).urgent).toBe(true);
  expect(JSON.parse(web_payload(intent))).not.toHaveProperty('urgent');
});
