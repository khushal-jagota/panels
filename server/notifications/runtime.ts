import { deliver_reminders } from './reminder_delivery.ts';
import type { Database } from '../core/database/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { APNsAdapter, APNsResult, WebPushAdapter } from './contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { canonical_server_origin } from './payload.ts';
import * as data from './data.ts';
import * as apns_data from './apns_data.ts';
import * as live_activity_data from './live_activity_data.ts';
import { plan_live_activity, read_review_cards } from './live_activity.ts';
import { next_refused_reply_push, record_refused_reply_push } from './refused_replies.ts';
import { task_alert_is_current } from './attention.ts';
import { desktop_notification_streams } from './desktop_streams.ts';
export interface NotificationLoopOptions {
  database: Database;
  clock: Clock;
  canonical_origin: string | null;
  adapter: WebPushAdapter;
  apns_adapter: APNsAdapter | null;
  write_admission?: WriteAdmission;
}
export class NotificationLoop {
  private readonly options: NotificationLoopOptions;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active: Promise<number> | null = null;
  private stopped = true;
  private interval = 60;
  private stop_requested = false;
  private expired = false;
  private readonly pending = new Set<Promise<number>>();
  private closing: Promise<void> | undefined;
  private shutdown_settlement: Promise<void> | undefined;
  private wake_pending = false;
  constructor(options: NotificationLoopOptions) {
    this.options = options;
  }
  reconcile_imported_state(): void {
    this.options.database.write((sql) => data.reconcile_attention(sql));
  }
  poll_once(): Promise<number> {
    if (this.stop_requested) return Promise.resolve(0);
    // Publish ownership before a queue write or adapter can synchronously request stop.
    const task = Promise.resolve().then(() => (this.stop_requested ? 0 : this.deliver_once()));
    this.pending.add(task);
    return task.finally(() => this.pending.delete(task));
  }
  private async deliver_once(): Promise<number> {
    const admission = this.options.write_admission?.lease('save');
    if (admission && !admission.admitted) {
      admission.release();
      return 0;
    }
    try {
      const { database, clock, adapter, apns_adapter } = this.options;
      const now = clock.nowUnix();
      const pending_work = database.read((sql) => ({
        edges: data.has_undecided_edges(sql),
        web: data.has_pending_deliveries(sql),
        apns: apns_data.has_pending_deliveries(sql),
      }));
      const allowed: Parameters<typeof data.queue_deliveries>[2] = [];
      if (pending_work.edges) database.write((sql) => data.queue_deliveries(sql, now, allowed));
      const desktop = desktop_notification_streams(database);
      if (desktop.listening)
        for (const { edge, intent } of allowed)
          if (database.read((sql) => data.delivery_is_current(sql, edge, now)))
            desktop.send(intent);
      const deliveries =
        pending_work.web || pending_work.edges
          ? database.write((sql) => data.pending_deliveries(sql, now))
          : [];
      const identity =
        deliveries.length > 0 ? database.read((sql) => data.read_web_push_identity(sql)) : null;
      let sent = await deliver_reminders(this.options, () => this.stop_requested);
      for (const delivery of deliveries) {
        if (this.stop_requested) return sent;
        const send_now = clock.nowUnix();
        if (!database.read((sql) => data.delivery_is_current(sql, delivery.edge, send_now))) {
          database.write((sql) => data.expire_stale_deliveries(sql, send_now));
          continue;
        }
        if (!database.read((sql) => task_alert_is_current(sql, delivery.edge))) continue;
        sent++;
        const result = await adapter.send(delivery.subscription, delivery.intent, identity!, {
          subject: this.options.canonical_origin || 'https://localhost',
        });
        if (this.expired) return sent;
        database.write((sql) =>
          data.record_delivery_result(sql, delivery, { ...result, now: send_now }),
        );
      }
      if (this.stop_requested) return sent;
      const native =
        pending_work.apns || pending_work.edges
          ? database.write((sql) => apns_data.pending_deliveries(sql, now))
          : [];
      const origin = canonical_server_origin(this.options.canonical_origin);
      if (apns_adapter && origin) {
        for (const delivery of native) {
          if (this.stop_requested) return sent;
          if (!apns_adapter.reaches(delivery.device)) continue;
          const send_now = clock.nowUnix();
          if (!database.read((sql) => data.delivery_is_current(sql, delivery.edge, send_now))) {
            database.write((sql) => data.expire_stale_deliveries(sql, send_now, true));
            continue;
          }
          if (!database.read((sql) => task_alert_is_current(sql, delivery.edge))) continue;
          sent++;
          const result = await apns_adapter.send(delivery, { server_url: origin, now: send_now });
          if (this.expired) return sent;
          database.write((sql) => apns_data.record_result(sql, delivery, result, send_now));
        }
        for (let after = 0; !this.stop_requested;) {
          const send_now = clock.nowUnix();
          const push = database.read((sql) => next_refused_reply_push(sql, after, send_now));
          if (push === null) break;
          after = push.message_order;
          if (!apns_adapter.reaches(push.delivery.device)) continue;
          sent++;
          const result = await apns_adapter.send(push.delivery, {
            server_url: origin,
            now: send_now,
          });
          if (this.expired) return sent;
          database.write((sql) =>
            record_refused_reply_push(sql, after, push.delivery, result, send_now),
          );
        }
      }
      if (apns_adapter && !this.stop_requested)
        sent += await this.push_live_activities(apns_adapter);
      return sent;
    } finally {
      admission?.release();
    }
  }
  private async push_live_activities(apns_adapter: APNsAdapter): Promise<number> {
    const { database, clock } = this.options;
    // A phone without a way keeps its state, so its card continues when the way comes back.
    const snapshot = database.read((sql) => {
      const devices = live_activity_data
        .live_activity_devices(sql)
        .filter((device) => apns_adapter.reaches(device));
      if (!devices.length) return null;
      const cards = read_review_cards(sql);
      return cards === null ? null : { devices, cards };
    });
    if (!snapshot) return 0;
    const { devices, cards } = snapshot;
    let sent = 0;
    for (const device of devices) {
      if (this.stop_requested) return sent;
      const now = clock.nowUnix();
      if (plan_live_activity(device, cards, now) === null) continue;
      const reservation = database.write((sql) => {
        const current_cards = read_review_cards(sql);
        return current_cards === null
          ? null
          : live_activity_data.reserve_live_activity(sql, device.device_id, current_cards, now);
      });
      if (!reservation) continue;
      sent++;
      let result: APNsResult;
      try {
        result = await apns_adapter.send_live_activity(
          {
            token: reservation.plan.token,
            bundle_id: device.bundle_id,
            environment: device.environment,
            message_key: device.message_key,
            plan: reservation.plan,
          },
          { now },
        );
      } catch {
        // Never persist provider exceptions: they can contain credentials or request tokens.
        result = { delivered: false, failure_category: 'transport' };
      }
      if (this.expired) return sent;
      database.write((sql) =>
        live_activity_data.finish_live_activity(sql, reservation, result, clock.nowUnix()),
      );
    }
    return sent;
  }
  start(interval: number): void {
    if (this.timer || this.active || this.stop_requested)
      throw new Error('notification loop already started or stopped');
    this.stopped = false;
    this.interval = interval;
    this.run();
  }
  wake(): void {
    if (this.stopped) return;
    if (this.active) {
      this.wake_pending = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.run();
  }
  private run(): void {
    if (this.stopped) return;
    // Install the in-flight latch before a queue write can emit a commit wake.
    this.active = Promise.resolve().then(() => this.poll_once());
    void this.active
      .catch((error) => console.error('notification poll failed', error))
      .finally(() => {
        this.active = null;
        if (!this.stopped) {
          const delay = this.wake_pending ? 0 : this.interval * 1000;
          this.wake_pending = false;
          this.timer = setTimeout(() => {
            this.timer = null;
            this.run();
          }, delay);
        }
      });
  }
  settled(): Promise<void> {
    return (
      this.shutdown_settlement ??
      Promise.allSettled([...this.pending, ...(this.active ? [this.active] : [])]).then(() => {})
    );
  }
  stop(options: StopOptions): Promise<void> {
    if (this.closing) return this.closing;
    this.stop_requested = true;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const deadline = options.deadline;
    const sends = Promise.allSettled([...this.pending, ...(this.active ? [this.active] : [])]);
    this.shutdown_settlement = Promise.resolve().then(async () => {
      await sends;
      await this.options.apns_adapter?.close();
    });
    this.closing = observe_shutdown(
      this.shutdown_settlement,
      { deadline },
      'Shutdown deadline expired; ownership retained: notifications',
      ['notifications'],
    ).finally(() => {
      // A late transport result remains owned, but cannot use the database again.
      this.expired = true;
    });
    return this.closing;
  }
}
