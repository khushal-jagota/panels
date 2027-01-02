import { Readable } from 'node:stream';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import {
  NOTIFICATION_SUBJECTS,
  NOTIFICATION_TYPE_BY_ID,
  notification_preference_is_valid,
} from './contracts.ts';
import type { APNsDevice, LiveActivityReport } from './contracts.ts';
import { iphone_push_way, type PhoneWayConfig } from './phone_sender.ts';
import { read_answer } from '../database_readers/index.ts';
import { type desktop_reminders, reminder_shown, reminder_status } from './reminders.ts';
import * as data from './data.ts';
import * as apns_data from './apns_data.ts';
import * as live_activity_data from './live_activity_data.ts';
import { desktop_notification_streams } from './desktop_streams.ts';
import { LIVE_HEARTBEAT_MS } from '../live_updates/contracts.ts';
import { STREAM_RETRY_FRAME } from '../core/http/live_streams/configuration.ts';
import { declared_client } from '../client_versions/identity.ts';
import { client_removed } from '../client_versions/data.ts';
import { read_server_location } from '../server_link/data.ts';
import type { ClientKind } from '../client_versions/contracts.ts';
/** The app that registers a token, so that Remove on the Devices list can delete it. */
function client_device_id(request: FastifyRequest, kind: ClientKind): string | null {
  const client = declared_client(request.headers['x-regular-staff-client']);
  return client?.kind === kind ? client.device_id : null;
}
function settings(sql: ReadSql, config: PhoneWayConfig) {
  const preferences = data.resolved_preferences(sql);
  const identity = data.read_web_push_identity(sql);
  return {
    subjects: NOTIFICATION_SUBJECTS.map((subject) => ({
      key: subject.key,
      label: subject.label,
      types: subject.notification_type_ids.map((id) => {
        const type = NOTIFICATION_TYPE_BY_ID.get(id)!;
        return {
          id,
          label: type.label,
          description: type.description,
          enabled: preferences.get(data.preference_key(subject.key, id))!,
        };
      }),
    })),
    vapid_public_key: identity.public_key,
    iphone_push: iphone_push_way(config),
  };
}
const deviceBody = {
  type: 'object',
  required: ['device_token', 'bundle_id', 'environment'],
  properties: {
    device_token: { type: 'string', minLength: 2, maxLength: 512, pattern: '^(?:[0-9a-f]{2})+$' },
    bundle_id: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[A-Za-z0-9.-]+$' },
    environment: { type: 'string', enum: ['development', 'production'] },
  },
};
const registrationBody = {
  ...deviceBody,
  properties: {
    ...deviceBody.properties,
    message_key: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
};
const tokenField = {
  type: ['string', 'null'],
  minLength: 2,
  maxLength: 512,
  pattern: '^(?:[0-9a-f]{2})+$',
};
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/notifications/settings', async () =>
    services.database.read((sql) => settings(sql, services.config)),
  );
  app.get<{ Params: { tag: string } }>(
    '/notifications/desktop/reminders/:tag',
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      // Short read: the tag is the primary key and returns one display flag.
      const row = services.database.read((sql) => reminder_status(sql, request.params.tag));
      return { active: !!row, shown: !!row?.shown };
    },
  );
  app.put<{ Params: { tag: string } }>(
    '/notifications/desktop/reminders/:tag/shown',
    async (request) => ({
      active: services.database.write((tx) => reminder_shown(tx, request.params.tag)),
    }),
  );
  // The desktop app's live stream. Each event is one notification the policy allowed.
  const desktop_streams = new Set<Readable>();
  app.addHook('preClose', async () => {
    for (const stream of desktop_streams) stream.destroy();
  });
  app.get('/notifications/desktop', { config: { uncompressed: true } }, async (request, reply) => {
    const stream = new Readable({ read() {} });
    stream.push(STREAM_RETRY_FRAME);
    // The Mac app counts the stream as lost after 2.5 of these.
    stream.push(`data: ${JSON.stringify({ heartbeat_ms: LIVE_HEARTBEAT_MS })}\n\n`);
    // Remove on another device ends an open stream before its next notification or keep-alive.
    // The Mac app's reconnect is then refused as removed, and the app erases itself.
    const client = declared_client(request.headers['x-regular-staff-client']);
    let ended = false;
    // A server that moved ends it too. The reconnect then gets the new address.
    const finished = (): boolean => {
      if (ended) return true;
      const over = services.database.read(
        (sql) =>
          read_server_location(sql)?.state === 'moved' ||
          (client !== null && client_removed(sql, client)),
      );
      if (!over) return false;
      ended = true;
      stream.push(null);
      return true;
    };
    const streams = desktop_notification_streams(services.database);
    const send = (value: unknown) => {
      if (!stream.destroyed && !finished()) stream.push(`data: ${JSON.stringify(value)}\n\n`);
    };
    let previous: string | undefined;
    // A live send can arrive while the reader prepares the initial replay.
    let live_during_replay: Set<string> | undefined = new Set();
    let revision = 0;
    async function sync() {
      const current = ++revision;
      const body = await read_answer(services, 'desktop_reminders', !!live_during_replay, 'long');
      if (current !== revision || stream.destroyed) return;
      const { tags, missed }: ReturnType<typeof desktop_reminders> = JSON.parse(body.toString());
      const key = JSON.stringify(tags);
      if (previous !== key) send({ reminder_tags: tags });
      previous = key;
      for (const reminder of missed) if (!live_during_replay?.has(reminder.tag)) send(reminder);
      live_during_replay = undefined;
    }
    const refresh = () => void sync().catch(() => stream.destroy());
    const stop_sync = streams.watch_reminders(refresh);
    const stop_listening = streams.listen((notification) => {
      live_during_replay?.add(notification.tag);
      send(notification);
    });
    refresh();
    const timer = setInterval(() => {
      if (!stream.destroyed && !finished()) stream.push(': keep-alive\n\n');
    }, LIVE_HEARTBEAT_MS);
    timer.unref();
    desktop_streams.add(stream);
    stream.once('close', () => {
      clearInterval(timer);
      stop_sync();
      stop_listening();
      desktop_streams.delete(stream);
    });
    reply.raw.once('close', () => stream.destroy());
    reply.header('content-type', 'text/event-stream; charset=utf-8');
    reply.raw.setHeader('content-type', 'text/event-stream; charset=utf-8');
    reply.raw.flushHeaders();
    return reply.send(stream);
  });
  app.put<{
    Params: { subject_key: string; notification_type: string };
    Body: { enabled: boolean };
  }>(
    '/notifications/preferences/:subject_key/:notification_type',
    {
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const { subject_key, notification_type } = request.params;
      if (!notification_preference_is_valid(subject_key, notification_type))
        throw new PlannerError(
          'not_found',
          `notification preference not found: ${subject_key}/${notification_type}`,
        );
      return services.database.write((sql) => {
        data.set_preference(
          sql,
          subject_key,
          notification_type,
          request.body.enabled,
          services.clock.nowUnix(),
        );
        return settings(sql, services.config);
      });
    },
  );
  app.post<{ Body: { endpoint: string; keys: { p256dh: string; auth: string } } }>(
    '/notifications/subscriptions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['endpoint', 'keys'],
          properties: {
            endpoint: { type: 'string', minLength: 12, maxLength: 4096 },
            keys: {
              type: 'object',
              required: ['p256dh', 'auth'],
              properties: {
                p256dh: { type: 'string', minLength: 8, maxLength: 512 },
                auth: { type: 'string', minLength: 8, maxLength: 256 },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const body = request.body;
      let valid = false;
      try {
        const authority = /^https:\/\/([^/?#]+)/i.exec(body.endpoint)?.[1];
        const url = new URL(body.endpoint);
        valid =
          authority !== undefined &&
          !authority.includes('@') &&
          url.protocol === 'https:' &&
          !!url.host;
      } catch {
        /* invalid endpoint reports the product error below */
      }
      if (!valid)
        throw new PlannerError('validation', 'push subscription endpoint must be an HTTPS URL');
      return services.database.write((sql) => ({
        subscription_id: data.register_subscription(sql, {
          endpoint: body.endpoint,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
          client_device_id: client_device_id(request, 'browser'),
          now: services.clock.nowUnix(),
        }).subscription_id,
      }));
    },
  );
  app.delete<{ Params: { subscription_id: string } }>(
    '/notifications/subscriptions/:subscription_id',
    async (request) =>
      services.database.write((sql) => ({
        removed: data.remove_subscription(sql, request.params.subscription_id),
      })),
  );
  app.put<{
    Body: {
      device_token: string;
      bundle_id: string;
      environment: APNsDevice['environment'];
      message_key?: string;
    };
  }>('/notifications/apns/devices', { schema: { body: registrationBody } }, async (request) => {
    // A phone registers an address with its message key, or an open Apple token without one.
    const through_service = request.body.message_key !== undefined;
    if (iphone_push_way(services.config) !== (through_service ? 'service' : 'direct'))
      throw new PlannerError('gateway_offline', 'native push delivery is not configured');
    if (!through_service && !services.config.apns!.bundle_ids.includes(request.body.bundle_id))
      throw new PlannerError('validation', 'native push bundle ID is not allowed');
    const registration_version = services.database.write((sql) =>
      apns_data.register_device(sql, {
        ...request.body,
        client_device_id: client_device_id(request, 'ios'),
        now: services.clock.nowUnix(),
      }),
    );
    return { registered: true, registration_version };
  });
  app.delete<{
    Body: { device_token: string; bundle_id: string; environment: APNsDevice['environment'] };
  }>('/notifications/apns/devices', { schema: { body: deviceBody } }, async (request) => {
    return services.database.write((sql) => ({
      removed: apns_data.remove_device(sql, request.body),
    }));
  });
  app.get('/notifications/apns/live-activity/history', async () => {
    return { events: services.database.read(live_activity_data.live_activity_history) };
  });
  // Legacy token-only reports never authorize starts. Modern reports are registration-scoped.
  app.put<{
    Body: {
      device_token: string;
      bundle_id: string;
      environment: APNsDevice['environment'];
    } & LiveActivityReport;
  }>(
    '/notifications/apns/live-activity',
    {
      schema: {
        body: {
          ...deviceBody,
          properties: {
            ...deviceBody.properties,
            push_to_start_token: tokenField,
            update_token: tokenField,
            registration_version: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            observed_generation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            selected_activity_id: { type: ['string', 'null'], maxLength: 200 },
            activities: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                required: ['id', 'generation', 'state'],
                additionalProperties: false,
                properties: {
                  id: { type: 'string', minLength: 1, maxLength: 200 },
                  generation: {
                    type: ['integer', 'null'],
                    minimum: 0,
                    maximum: Number.MAX_SAFE_INTEGER,
                  },
                  state: {
                    type: 'string',
                    enum: ['active', 'stale', 'pending', 'ended', 'dismissed'],
                  },
                },
              },
            },
          },
          dependencies: {
            activities: [
              'registration_version',
              'revision',
              'observed_generation',
              'selected_activity_id',
            ],
            registration_version: [
              'activities',
              'revision',
              'observed_generation',
              'selected_activity_id',
            ],
          },
        },
      },
    },
    async (request) => {
      const { device_token, bundle_id, environment, ...report } = request.body;
      const result = services.database.write((sql) =>
        live_activity_data.register_live_activity(
          sql,
          { device_token, bundle_id, environment },
          report,
          services.clock.nowUnix(),
        ),
      );
      if (!result.registered)
        throw new PlannerError('not_found', 'register this device for native push first');
      return result;
    },
  );
};
