import { runInNewContext } from 'node:vm';
import { expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { fixture, crashed_copy, now } from '../tests/ticket_fixture.ts';
import { initialize_notifications, register_subscription } from './data.ts';
import { register_device } from './apns_data.ts';
import {
  enqueue_reminder,
  withdraw_reminder,
  reminder_shown,
  missed_reminders,
  reminder_tags,
} from './reminders.ts';
import { NotificationLoop } from './runtime.ts';
import { service_worker_script } from './service_worker.ts';
import { notification_payload } from './web_push.ts';
import type { NotificationIntent } from './contracts.ts';

const reminder = {
  title: 'Call',
  body: 'Call Jo',
  route: '#/calendar/event/example?at=2027-01-03',
  button: { label: 'Join', url: 'https://meet.example/room' },
  wait_until_shown: true,
};

test('a provider acceptance survives as unconfirmed work until display, withdrawal or replacement', async () => {
  let database = fixture();
  database.write((tx) => {
    initialize_notifications(tx, now);
    register_subscription(tx, { endpoint: 'https://push.invalid/', p256dh: 'p', auth: 'a', now });
    register_device(tx, {
      device_token: 'ab',
      bundle_id: 'test.invalid',
      environment: 'development',
      now,
    });
    enqueue_reminder(tx, 'owner', 'call', reminder, now);
    enqueue_reminder(tx, 'owner', 'once', { ...reminder, wait_until_shown: false }, now);
    enqueue_reminder(tx, 'other', 'private', reminder, now);
  });
  const web: NotificationIntent[] = [];
  const phone = vi.fn(async () => ({ delivered: true }));
  const poll = (time: number) =>
    new NotificationLoop({
      database,
      clock: new TestClock(new Date(time * 1000).toISOString()),
      canonical_origin: 'https://home.invalid',
      adapter: {
        send: async (_, intent) => {
          web.push(intent);
          return { delivered: true };
        },
      },
      apns_adapter: {
        reaches: () => true,
        send: phone,
        send_live_activity: async () => ({ delivered: true }),
        close() {},
      },
    }).poll_once();
  await poll(now);
  expect(web).toHaveLength(2);
  database = crashed_copy(database);
  const [late] = database.read(missed_reminders);
  expect(late).toMatchObject({ route: '/' + reminder.route, button: reminder.button });
  await poll(now + 86400);
  expect(web.slice(2)).toEqual([late]);
  expect(phone).toHaveBeenCalledTimes(2);
  database.write((tx) => {
    enqueue_reminder(tx, 'owner', 'call', reminder, now + 86400);
    expect(reminder_shown(tx, late!.tag)).toBe(false);
  });
  await poll(now + 86400);
  const current = web.at(-1)!;
  expect(current.tag).not.toBe(late!.tag);
  database.write((tx) => reminder_shown(tx, current.tag));
  await poll(now + 172800);
  expect(web).toHaveLength(4);
  expect(database.read(missed_reminders)).toEqual([]);
  database.write((tx) => withdraw_reminder(tx, 'call'));
  expect(database.read(reminder_tags)).not.toContain(current.tag);
});

test('the browser reports display after success, closes a concurrent withdrawal and opens separate destinations', async () => {
  const payload = JSON.parse(
    notification_payload({
      ...reminder,
      route: '/' + reminder.route,
      reply: null,
      tag: 'reminder:example',
    }),
  );
  const openWindow = vi.fn();
  const close = vi.fn();
  const showNotification = vi
    .fn()
    .mockRejectedValueOnce(new Error('no permission'))
    .mockResolvedValue(undefined);
  const fetch = vi.fn(async (_url: string, options?: { method: string }) => ({
    ok: true,
    json: async () => ({ active: !options }),
  }));
  const handlers: Record<string, (event: unknown) => void> = {};
  runInNewContext(await service_worker_script(), {
    URL,
    fetch,
    Notification: { maxActions: 1 },
    self: {
      location: new URL('https://home.test/service-worker.js'),
      addEventListener(name: string, fn: (event: unknown) => void) {
        handlers[name] = fn;
      },
      clients: { openWindow, matchAll: async () => [] },
      registration: { showNotification, getNotifications: async () => [{ close }] },
    },
  });
  function dispatch(type: string, event: object) {
    return new Promise<void>((resolve) => handlers[type]({ ...event, waitUntil: resolve }));
  }
  const push = () => dispatch('push', { data: { json: () => payload } });
  await expect(push()).rejects.toThrow('no permission');
  expect(fetch).toHaveBeenCalledTimes(1);
  await push();
  expect(fetch).toHaveBeenLastCalledWith(expect.stringMatching(/\/shown$/), { method: 'PUT' });
  expect(close).toHaveBeenCalledOnce();
  const options = showNotification.mock.lastCall![1];
  expect(options.actions).toEqual([{ action: 'open', title: 'Join' }]);
  const notification = { ...options, close };
  await dispatch('notificationclick', { notification, action: 'open' });
  await dispatch('notificationclick', { notification, action: '' });
  expect(openWindow.mock.calls).toEqual([[reminder.button.url], ['/' + reminder.route]]);
});
