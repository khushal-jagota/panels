import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/** A task that holds the main thread at least this long writes one journal line. */
export const SLOW_TASK_MS = 200;
const SUMMARY_INTERVAL_MS = 60_000;

let rows_touched = 0;
/** Database statements call this with the rows they returned or changed. */
export function count_rows(count: number): void {
  rows_touched += count;
}

const OWN_FRAMES = /core\/(database\/index|slow_tasks)\.ts/;
function caller(): string {
  const frame = (new Error().stack ?? '')
    .split('\n')
    .slice(1)
    .find((line) => !OWN_FRAMES.test(line) && /\.ts:\d+/.test(line));
  return /([^/\s(]+(?:\/[^/\s(]+)*\.ts:\d+)/.exec(frame ?? '')?.[1] ?? 'unknown';
}

export function journal(line: Record<string, unknown>): void {
  console.warn(`slow_task ${JSON.stringify(line)}`);
}

/** Milliseconds of each named work since the last check. Null while no server watches its turns. */
let turn_work: Map<string, number> | null = null;
let inside_named_work = false;
const TURN_CHECK_MS = 50;
/** Shorter work shares one name, so a normal request never pays for a name. */
const SMALL_WORK_MS = 5;
function note_work(name: () => string, ms: number): void {
  const key = ms < SMALL_WORK_MS ? 'small work' : name();
  turn_work?.set(key, (turn_work.get(key) ?? 0) + ms);
}
/**
 * Name `work` for the line of a long turn. Only its synchronous part counts: the time until an
 * async function first waits. Work inside other named work belongs to the outer name.
 */
export function named_work<T>(name: string | (() => string), work: () => T): T {
  if (turn_work === null || inside_named_work) return work();
  inside_named_work = true;
  const started = performance.now();
  try {
    return work();
  } finally {
    inside_named_work = false;
    note_work(typeof name === 'string' ? () => name : name, performance.now() - started);
  }
}

/** `/api/resource-body` serves every page, so its key says which kind. Never write the key itself. */
const PAGE_KINDS: readonly [RegExp, string][] = [
  [/^\/api\/tickets\/[^/]+\/workspace/, 'Ticket page'],
  [/^\/api\/tickets\?/, 'Ticket list'],
  [/^\/api\/(chief|managers\/[^/]+)\/page\/readings/, 'charts'],
  [/^\/api\/(chief\/page|managers\/[^/]+\/(page|workspace-content))/, 'Manager page'],
  [/^\/api\/review/, 'Review'],
];
/** The route and, for a page body, the kind of page. No ID, title or text. */
export function request_work_name(request: FastifyRequest): string {
  const route = `${request.method} ${request.routeOptions.url ?? 'unmatched'}`;
  if (route !== 'GET /api/resource-body') return route;
  const key = String((request.query as { key?: unknown }).key);
  return `${route} ${PAGE_KINDS.find(([pattern]) => pattern.test(key))?.[1] ?? 'other'}`;
}

/**
 * Write one line for each turn that holds the main thread at least SLOW_TASK_MS. Such a turn makes
 * this check late. `ms` is the time since the last check without the time in which the thread had
 * nothing to do, so up to TURN_CHECK_MS of earlier work can be in it.
 */
function watch_long_turns(): () => void {
  const work = (turn_work = new Map<string, number>());
  let last = performance.eventLoopUtilization();
  const timer = setTimeout(() => {
    const now = performance.eventLoopUtilization();
    const ms = now.active - last.active;
    last = now;
    if (ms >= SLOW_TASK_MS) {
      const named = [...work].sort((a, b) => b[1] - a[1]);
      const total = named.reduce((sum, [, each]) => sum + each, 0);
      journal({
        kind: 'long_turn',
        ms: Math.round(ms),
        named: Object.fromEntries(named.map(([name, each]) => [name, Math.round(each)])),
        not_named: Math.max(0, Math.round(ms - total)),
      });
    }
    work.clear();
    timer.refresh();
  }, TURN_CHECK_MS);
  timer.unref();
  return () => {
    clearTimeout(timer);
    if (turn_work === work) turn_work = null;
  };
}

/**
 * Run synchronous `work`. If it ran at least SLOW_TASK_MS, write one journal line with
 * the kind, label (the caller when `label` is omitted), duration and rows touched.
 */
export function timed_task<T>(kind: string, work: () => T, label?: string): T {
  const started = performance.now();
  const rows_before = rows_touched;
  const outermost = turn_work !== null && !inside_named_work;
  if (outermost) inside_named_work = true;
  try {
    return work();
  } finally {
    const ms = performance.now() - started;
    if (outermost) {
      inside_named_work = false;
      note_work(() => `${kind} ${(label ?? caller()).replace(/^.*\/server\//, '')}`, ms);
    }
    if (ms >= SLOW_TASK_MS)
      journal({
        kind,
        label: label ?? caller(),
        ms: Math.round(ms),
        rows: rows_touched - rows_before,
      });
  }
}

/** One line per slow HTTP request, one per long turn, and one event-loop delay line per minute. */
export function install_slow_task_logging(app: FastifyInstance): void {
  const started = new WeakMap<object, number>();
  const stop_watching = watch_long_turns();
  app.addHook('onRoute', (route) => {
    const handle = route.handler;
    route.handler = function (request, reply) {
      return named_work(
        () => request_work_name(request),
        () => handle.call(this, request, reply),
      );
    };
  });
  // Between these two hooks, Fastify turns the answer into text. They must stay synchronous. The
  // middleware refuses a request with a plain `send`. An async hook here delays that answer, so the
  // next hooks still run and can change its status.
  const encoding = new WeakMap<object, { at: number; turn: number }>();
  const turn = () => performance.nodeTiming.uvMetricsInfo.loopCount;
  app.addHook('preSerialization', (request, _reply, payload, done) => {
    encoding.set(request, { at: performance.now(), turn: turn() });
    done(null, payload);
  });
  app.addHook('onSend', (request, _reply, payload, done) => {
    const begun = encoding.get(request);
    if (begun?.turn === turn())
      note_work(() => request_work_name(request), performance.now() - begun.at);
    done(null, payload);
  });
  app.addHook('onRequest', async (request) => {
    started.set(request, performance.now());
  });
  app.addHook('onResponse', async (request, reply) => {
    const start = started.get(request);
    if (start === undefined) return;
    const ms = performance.now() - start;
    if (ms < SLOW_TASK_MS) return;
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/event-stream')) return;
    const length = Number(reply.getHeader('content-length'));
    journal({
      kind: 'http',
      label: `${request.method} ${request.routeOptions.url ?? 'unmatched'}`,
      ms: Math.round(ms),
      ...(Number.isFinite(length) ? { bytes: length } : {}),
    });
  });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let timer: ReturnType<typeof setTimeout>;
  const summarize = (): void => {
    const to_ms = (nanoseconds: number) => Math.round(nanoseconds / 1e6);
    journal({
      kind: 'event_loop_minute',
      p50_ms: to_ms(delay.percentile(50)),
      p99_ms: to_ms(delay.percentile(99)),
      max_ms: to_ms(delay.max),
    });
    delay.reset();
    timer = setTimeout(summarize, SUMMARY_INTERVAL_MS);
    timer.unref();
  };
  timer = setTimeout(summarize, SUMMARY_INTERVAL_MS);
  timer.unref();
  app.addHook('onClose', async () => {
    stop_watching();
    clearTimeout(timer);
    delay.disable();
  });
}
