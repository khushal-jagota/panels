/** These routes only read retained evidence. They never construct a host collector. */
import { MAX_CLIENT_EVENT_BYTES } from '../../failure_records/configuration.ts';
import { authenticate_machine_request } from '../../executor/app_transport.ts';
import { failure_sources } from './data/failure_sources.ts';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { HttpError } from '../../core/http/errors.ts';
import { integerQuery, QueryIntegerError, scalarQueries } from '../../list_reads/http.ts';
import { parse_client_identity } from '../../client_versions/identity.ts';
import {
  CLIENT_EVENT_BATCHES_PER_MINUTE,
  DeviceRateLimit,
  parse_client_events,
} from './connection_records.ts';
import { MetricsOperationalError, QueryLimitError, SnapshotExpiredError } from './contracts.ts';
import type { Resolution } from './contracts.ts';
import type { MetricsRuntime } from './runtime.ts';

function issue(type: string, key: string, msg: string, input: unknown, ctx?: unknown): unknown {
  return { type, loc: ['query', key], msg, input, ...(ctx === undefined ? {} : { ctx }) };
}
function integer(
  raw: string | undefined,
  key: string,
  fallback: number | null,
  minimum: number,
  errors: unknown[],
): number | null {
  if (raw === undefined) return fallback;
  try {
    const result = integerQuery(raw, key)!;
    if (result < minimum)
      errors.push(
        issue(
          'greater_than_equal',
          key,
          `Input should be greater than or equal to ${minimum}`,
          raw,
          { ge: minimum },
        ),
      );
    return result;
  } catch (error) {
    if (!(error instanceof QueryIntegerError)) throw error;
    errors.push(error.payload());
    return fallback;
  }
}
function floating(raw: string | undefined, key: string, errors: unknown[]): number {
  if (raw === undefined) {
    errors.push(issue('missing', key, 'Field required', null));
    return NaN;
  }
  const clean = raw.trim();
  if (
    !/^[+-]?(?:(?:\d+(?:_\d+)*(?:\.(?:\d+(?:_\d+)*)?)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+(?:_\d+)*)?|inf(?:inity)?|nan)$/i.test(
      clean,
    )
  ) {
    errors.push(
      issue(
        'float_parsing',
        key,
        'Input should be a valid number, unable to parse string as a number',
        raw,
      ),
    );
    return NaN;
  }
  if (/^[+-]?inf(?:inity)?$/i.test(clean)) return clean.startsWith('-') ? -Infinity : Infinity;
  return Number(clean.replaceAll('_', ''));
}
function text(
  raw: string | undefined,
  key: string,
  minimum: number,
  maximum: number,
  required: boolean,
  errors: unknown[],
): string | null {
  if (raw === undefined) {
    if (required) errors.push(issue('missing', key, 'Field required', null));
    return null;
  }
  const length = Array.from(raw).length;
  if (length < minimum)
    errors.push(
      issue(
        'string_too_short',
        key,
        `String should have at least ${minimum} character${minimum === 1 ? '' : 's'}`,
        raw,
        { min_length: minimum },
      ),
    );
  if (length > maximum)
    errors.push(
      issue('string_too_long', key, `String should have at most ${maximum} characters`, raw, {
        max_length: maximum,
      }),
    );
  return raw;
}
async function stored<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof SnapshotExpiredError) throw new HttpError(410, error.message);
    if (error instanceof QueryLimitError) throw new HttpError(422, error.message);
    if (error instanceof MetricsOperationalError)
      throw new HttpError(503, 'VPS metrics storage is unavailable');
    throw error;
  }
}
type EventRecorder = Pick<MetricsRuntime, 'wall_clock' | 'record_client_events'>;
function event_intake() {
  const batches = new DeviceRateLimit(CLIENT_EVENT_BATCHES_PER_MINUTE);
  return async (
    runtime: EventRecorder,
    reply: FastifyReply,
    device_id: string,
    kind: string,
    body: unknown,
    machine: boolean,
  ) => {
    if (!batches.admit(device_id, runtime.wall_clock() * 1000))
      return reply
        .code(429)
        .header('retry-after', '60')
        .send({
          error: {
            code: 'rate_limited',
            message: 'Too many client event batches for this device.',
            detail: {},
          },
        });
    let events;
    try {
      events = parse_client_events(
        body,
        machine ? 'machine' : kind === 'desktop' ? 'desktop' : undefined,
      );
    } catch (error) {
      throw new HttpError(422, (error as Error).message);
    }
    await stored(async () => runtime.record_client_events(device_id, kind, events));
    return { accepted: events.length };
  };
}

/** The local Unix socket admits only executor routes. Authenticate the machine, not a declared device id. */
export function machine_event_routes(
  runtime: EventRecorder,
  services: Pick<AreaServices, 'database' | 'config'>,
): FastifyPluginAsync {
  const accept = event_intake();
  return async (app) => {
    app.post(
      '/api/executor/client-events',
      { bodyLimit: MAX_CLIENT_EVENT_BYTES },
      async (request, reply) => {
        const machine = authenticate_machine_request(request, services);
        return accept(runtime, reply, machine, 'machine', request.body, true);
      },
    );
  };
}

export function create_metrics_routes(
  runtime: MetricsRuntime | null,
): FastifyPluginAsync<AreaServices> {
  function current(): MetricsRuntime {
    if (!runtime) throw new HttpError(503, 'VPS metrics runtime is unavailable');
    return runtime;
  }
  const accept = event_intake();
  return async (app, services) => {
    app.get('/vps-metrics/latest', async () => stored(() => current().latest()));
    app.get<{ Querystring: { sequence?: string; offset?: string; limit?: string } }>(
      '/vps-metrics/processes',
      async (request) => {
        const query = scalarQueries(request.query),
          errors: unknown[] = [];
        const sequence = integer(query.sequence, 'sequence', null, 1, errors);
        const offset = integer(query.offset, 'offset', 0, 0, errors)!;
        const limit = integer(query.limit, 'limit', 250, 1, errors)!;
        if (errors.length) throw new HttpError(422, errors);
        const runtime = current();
        if (limit > runtime.config.process_page_rows)
          throw new HttpError(422, 'Process page exceeds configured row limit');
        return stored(() =>
          runtime.read({
            kind: 'processes',
            now: runtime.wall_clock(),
            query: { sequence, offset, limit },
          }),
        );
      },
    );
    app.get<{
      Querystring: {
        signal?: string;
        start?: string;
        end?: string;
        resolution?: string;
        entity?: string;
      };
    }>('/vps-metrics/history', async (request) => {
      const query = scalarQueries(request.query),
        errors: unknown[] = [];
      const signal = text(query.signal, 'signal', 1, 200, true, errors)!;
      const start = floating(query.start, 'start', errors),
        end = floating(query.end, 'end', errors);
      const resolution = query.resolution ?? 'minute';
      if (!['raw', 'minute', 'coarse'].includes(resolution))
        errors.push(
          issue(
            'literal_error',
            'resolution',
            "Input should be 'raw', 'minute' or 'coarse'",
            resolution,
            { expected: "'raw', 'minute' or 'coarse'" },
          ),
        );
      const entity = text(query.entity, 'entity', 0, 500, false, errors);
      if (errors.length) throw new HttpError(422, errors);
      const runtime = current();
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= start ||
        end - start > runtime.config.coarse_seconds
      )
        throw new HttpError(422, 'History range exceeds configured retention or is invalid');
      return stored(() =>
        runtime.read({
          kind: 'history',
          query: { signal, entity, start, end, resolution: resolution as Resolution },
        }),
      );
    });
    // The records are about streams, so they live in the metrics store but not under its prefix.
    app.get<{
      Querystring: {
        since?: string;
        until?: string;
        device_id?: string;
        failures?: string;
        machine?: string;
        desktop?: string;
        limit?: string;
      };
    }>('/connection-records', async (request) => {
      const query = scalarQueries(request.query),
        errors: unknown[] = [];
      const runtime = current();
      const until = integer(
        query.until,
        'until',
        Math.round(runtime.wall_clock() * 1000),
        0,
        errors,
      )!;
      const since = integer(query.since, 'since', until - 86_400_000, 0, errors)!;
      const limit = integer(query.limit, 'limit', 100, 1, errors)!;
      const device_id = text(query.device_id, 'device_id', 1, 128, false, errors);
      if (limit > 500)
        errors.push(issue('less_than_equal', 'limit', 'Input should be at most 500', limit));
      if (errors.length) throw new HttpError(422, errors);
      if (query.failures === '1') {
        const machine = query.machine,
          desktop = query.desktop;
        if ([machine, desktop, device_id].filter((v) => v != null).length > 1)
          throw new HttpError(422, 'Choose one failure source filter.');
        let sources = services.database.read((sql) =>
          failure_sources(
            sql,
            Math.round(runtime.wall_clock() * 1000),
            services.config.executor_id,
          ),
        );
        const name = machine ?? desktop;
        if (name !== undefined) {
          sources = sources.filter(
            (source) =>
              source.client_kind === (machine !== undefined ? 'machine' : 'desktop') &&
              source.name === name,
          );
          if (sources.length !== 1)
            throw new HttpError(
              422,
              sources.length ? 'Ambiguous source name' : 'Unknown source name',
            );
        } else if (device_id) sources = sources.filter((source) => source.device_id === device_id);
        const selected = name === undefined ? undefined : sources[0];
        const records = await stored(() =>
          runtime.connection_records({
            since,
            until,
            limit,
            device_id: selected?.device_id ?? device_id,
            client_kind: selected?.client_kind,
            failures: true,
          }),
        );
        return { ...records, sources, since, until };
      }
      return stored(() => runtime.connection_records({ since, until, device_id, limit }));
    });
    app.post('/client-events', { bodyLimit: MAX_CLIENT_EVENT_BYTES }, async (request, reply) => {
      let client;
      try {
        client = parse_client_identity(
          request.headers['x-panels-client'] === undefined
            ? undefined
            : [request.headers['x-panels-client']].flat(),
        );
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      if (!client) throw new HttpError(400, 'Send an X-Panels-Client header.');
      const runtime = current();
      return accept(runtime, reply, client.device_id, client.kind, request.body, false);
    });
    app.post('/vps-metrics/activity', async () =>
      stored(async () => ({ active_until: await current().renew_activity() })),
    );
  };
}
