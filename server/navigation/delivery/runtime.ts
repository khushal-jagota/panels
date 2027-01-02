import { named_work } from '../../core/slow_tasks.ts';
import type { AreaServices } from '../../core/authority/register.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import type {
  CurrentAuthority,
  CurrentViewSnapshot,
  ViewRequest,
} from '../../shared/navigation.ts';
import type { NavigationAuthority } from '../contracts.ts';
import { compact, rowText } from '../logic/json.ts';
import { windowKey } from '../logic/view.ts';
import { coverage } from '../data/registry.ts';
import { DELIVERY } from './configuration.ts';
import { RetentionTracker } from './retention.ts';
import { HttpRequestScope } from '../../core/http/lifetime.ts';
import type { LiveFrame, LiveSink } from '../../live_updates/contracts.ts';
type Coverage = CurrentViewSnapshot['coverage'];
interface Notice {
  coverage: Coverage;
  keys: Set<string>;
  sections: Set<string>;
  aggregate: boolean;
  reset: boolean;
}
const key = (kind: string, id: string): string => compact([kind, id]);
function notice(sql: ReadSql, previous: Coverage | null): Notice {
  const current = coverage(sql);
  const result: Notice = {
    coverage: current,
    keys: new Set(),
    sections: new Set(),
    aggregate: false,
    reset: false,
  };
  if (
    !previous ||
    (['scope', 'schema_version', 'semantics', 'epoch'] as const).some(
      (name) => current[name] !== previous[name],
    )
  )
    return { ...result, aggregate: true, reset: true };
  const after = Number(previous.revision),
    revision = Number(current.revision);
  if (revision < after) return { ...result, aggregate: true, reset: true };
  const changes = sql.all<{ revision: number; footprint: string }>(
    'SELECT revision,footprint FROM navigation_view_changes WHERE revision>? ORDER BY revision',
    [after],
  );
  if (
    revision !== after &&
    (!changes.length ||
      changes[0].revision !== after + 1 ||
      changes.at(-1)!.revision !== revision ||
      changes.length !== revision - after)
  )
    return { ...result, aggregate: true, reset: true };
  for (const change of changes) {
    const value = JSON.parse(change.footprint) as {
      keys: [string, string][];
      sections: string[];
      globals: boolean;
    };
    for (const [kind, id] of value.keys) result.keys.add(key(kind, id));
    for (const section of value.sections) result.sections.add(section);
    result.aggregate ||= value.globals;
  }
  return result;
}
export function difference(
  previous: CurrentViewSnapshot,
  current: CurrentViewSnapshot,
  rescope = false,
  windowDeltas = false,
): Record<string, unknown> & { event: string } {
  const { event: _event, mode: _mode, content, ...common } = current;
  if (!rescope && current.content_version === previous.content_version)
    return { ...common, event: 'checkpoint', previous_coverage: previous.coverage };
  const old = new Map(previous.content.records.map((row) => [key(row.kind, row.id), rowText(row)]));
  const fresh = new Set(content.records.map((row) => key(row.kind, row.id)));
  return {
    ...common,
    event: rescope ? 'rescope' : 'patch',
    previous_coverage: previous.coverage,
    previous_content_version: previous.content_version,
    upserts: content.records.filter((row) => old.get(key(row.kind, row.id)) !== rowText(row)),
    evictions: previous.content.records
      .filter((row) => !fresh.has(key(row.kind, row.id)))
      .map(({ kind, id }) => ({ kind, id })),
    ...(rescope || windowDeltas ? changedWindows(previous, current) : { windows: content.windows }),
    counts: content.counts,
    ...(compact(previous.content.working_tickets) === compact(content.working_tickets)
      ? {}
      : { working_tickets: content.working_tickets }),
  };
}
function changedWindows(
  previous: CurrentViewSnapshot,
  current: CurrentViewSnapshot,
): { windows: CurrentViewSnapshot['content']['windows']; window_order?: string[] } {
  const windows = current.content.windows;
  const order = windows.map((window) => window.window_id);
  const held = new Map(
    previous.content.windows.map((window) => [window.window_id, compact(window)]),
  );
  if (new Set(order).size !== order.length || held.size !== previous.content.windows.length)
    return { windows };
  return {
    windows: windows.filter((window) => held.get(window.window_id) !== compact(window)),
    window_order: order,
  };
}
function frame(value: object & { event: string }): LiveFrame {
  return { event: value.event, data: compact(value) };
}
class ScopedStream {
  private readonly lifetime: HttpRequestScope;
  private previous: CurrentViewSnapshot;
  private keys: Set<string>;
  private sections = new Set<string>();
  private wholeSidebar = false;
  private nextScope: { request: ViewRequest; snapshot: () => CurrentViewSnapshot } | undefined;
  private closed = false;
  private sending = true;
  private dirty = false;
  private pending: Coverage | undefined;
  private lastSend = Date.now();
  private readonly abort = new AbortController();
  private unwatch: () => void = () => {};
  private readonly sink: LiveSink;
  private readonly windowDeltas: boolean;
  private readonly authority: NavigationAuthority;
  private readonly token: CurrentAuthority;
  private snapshot: () => CurrentViewSnapshot;
  private readonly forget: () => void;
  constructor(
    sink: LiveSink,
    authority: NavigationAuthority,
    token: CurrentAuthority,
    request: ViewRequest,
    initial: CurrentViewSnapshot,
    snapshot: () => CurrentViewSnapshot,
    forget: () => void,
    lifetime: HttpRequestScope,
    windowDeltas: boolean,
  ) {
    this.sink = sink;
    this.windowDeltas = windowDeltas;
    this.lifetime = lifetime;
    this.authority = authority;
    this.token = token;
    this.snapshot = snapshot;
    this.forget = forget;
    this.previous = initial;
    this.keys = new Set(initial.content.records.map((row) => key(row.kind, row.id)));
    this.scope(request);
    this.unwatch = authority.watch(token, () => this.close());
    if (this.closed) {
      this.unwatch();
      return;
    }
    sink.on_closed(() => this.close());
    void this.send(frame(initial))
      .catch((error: unknown) => {
        console.warn('navigation stream initial send failed', error);
        this.close();
      })
      .finally(() => {
        this.sending = false;
        void this.flush();
      });
  }
  private scope(request: ViewRequest): void {
    this.sections = new Set(request.windows.map(windowKey));
    this.wholeSidebar = request.windows.some((window) => window.section === 'active_tickets');
  }
  rescope(request: ViewRequest, snapshot: () => CurrentViewSnapshot): void {
    if (this.closed) return;
    this.nextScope = { request, snapshot };
    void this.flush();
  }
  private send(body: LiveFrame | null): Promise<void> {
    return this.lifetime.track('Navigation stream', 'send', () => this.send_owned(body));
  }
  private async send_owned(body: LiveFrame | null): Promise<void> {
    if (this.closed) return;
    this.authority.validate(this.token);
    if (!this.sink.write(body)) {
      const deadline = setTimeout(() => this.abort.abort(), DELIVERY.sendTimeoutMilliseconds);
      try {
        await this.sink.drain(this.abort.signal);
      } finally {
        clearTimeout(deadline);
      }
    }
    this.authority.validate(this.token);
    this.lastSend = Date.now();
  }
  notify(value: Notice): void {
    if (this.closed) return;
    if (value.reset) {
      this.close();
      return;
    }
    this.pending = value.coverage;
    this.dirty ||=
      value.aggregate ||
      [...value.keys].some((item) => this.keys.has(item)) ||
      [...value.sections].some(
        (item) =>
          this.sections.has(item) || (this.wholeSidebar && item.startsWith('["rail_tickets",')),
      );
    void this.flush();
  }
  private flush(): Promise<void> {
    return this.lifetime.track('Navigation stream', 'flush', () =>
      named_work('sidebar', () => this.flush_owned()),
    );
  }
  private async flush_owned(): Promise<void> {
    if (this.closed || this.sending || (!this.changed() && !this.nextScope)) return;
    this.sending = true;
    try {
      const scope = this.nextScope;
      if (scope) {
        this.nextScope = undefined;
        this.authority.validate(this.token);
        const current = scope.snapshot();
        if (current.coverage.epoch !== this.previous.coverage.epoch) {
          this.close();
          return;
        }
        this.snapshot = scope.snapshot;
        this.scope(scope.request);
        await this.send(frame(difference(this.previous, current, true)));
        this.previous = current;
        this.keys = new Set(current.content.records.map((row) => key(row.kind, row.id)));
        return;
      }
      if (!this.pending) return;
      const target = this.pending,
        dirty = this.dirty;
      this.pending = undefined;
      this.dirty = false;
      this.authority.validate(this.token);
      if (Number(target.revision) > Number(this.previous.coverage.revision)) {
        const current = dirty ? this.snapshot() : { ...this.previous, coverage: target };
        if (current.coverage.epoch !== this.previous.coverage.epoch) {
          this.close();
          return;
        }
        if (current.content_version === this.previous.content_version && !this.quiet()) {
          this.pending = target;
          return;
        }
        await this.send(frame(difference(this.previous, current, false, this.windowDeltas)));
        this.previous = current;
        this.keys = new Set(current.content.records.map((row) => key(row.kind, row.id)));
      }
    } catch (error) {
      console.warn('navigation stream update failed', error);
      this.close();
    } finally {
      this.sending = false;
      if ((this.changed() || this.nextScope) && !this.closed) void this.flush();
    }
  }
  private quiet(): boolean {
    return Date.now() - this.lastSend >= DELIVERY.heartbeatMilliseconds;
  }
  /** A new revision with the same content waits. The next patch or heartbeat covers it. */
  private changed(): boolean {
    return !!this.pending && (this.dirty || this.quiet());
  }
  heartbeat(): void {
    if (this.closed || this.sending || !this.quiet()) return;
    if (this.pending) return void this.flush();
    this.sending = true;
    void this.send(null)
      .catch((error: unknown) => {
        console.warn('navigation stream heartbeat failed', error);
        this.close();
      })
      .finally(() => {
        this.sending = false;
        void this.flush();
      });
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    this.unwatch();
    this.forget();
    this.sink.end();
  }
  get ended(): boolean {
    return this.closed;
  }
  get coverage(): Coverage {
    return this.previous.coverage;
  }
}
const SNAPSHOT_CACHE_LIMIT = 16;
export class ScopedDelivery {
  private readonly lifetime: HttpRequestScope;
  private previous: Coverage | null = null;
  private cachedCoverageKey: string | null = null;
  private readonly streams = new Set<ScopedStream>();
  private readonly snapshotCache = new Map<string, CurrentViewSnapshot>();
  private readonly retentionTracker = new RetentionTracker();
  private timer: ReturnType<typeof setInterval> | undefined;
  private unsubscribe?: () => void;
  private pendingPoll?: ReturnType<typeof setTimeout>;
  private retention: ReturnType<typeof setInterval> | undefined;
  private readonly database: Database;
  constructor(database: Database, lifetime = new HttpRequestScope()) {
    this.database = database;
    this.lifetime = lifetime;
  }
  start(changes?: AreaServices['changes']): void {
    if (this.timer) throw new Error('scoped navigation delivery already started');
    this.database.write((tx) => this.retentionTracker.prune(tx), { changeSignal: 'silent' });
    this.previous = this.database.read((sql) => coverage(sql));
    // A burst of commits needs one journal read for all open sidebars.
    // The periodic poll still covers silent writes and missed announcements.
    this.unsubscribe = changes?.subscribe(() => {
      if (!this.streams.size || this.pendingPoll) return;
      this.pendingPoll = setTimeout(
        () => named_work('sidebar', () => this.poll()),
        DELIVERY.commitBatchMilliseconds,
      );
    });
    this.timer = setInterval(
      () => named_work('sidebar', () => this.poll()),
      DELIVERY.pollMilliseconds,
    );
    this.retention = setInterval(() => {
      try {
        if (this.database.read((sql) => this.retentionTracker.needsPrune(sql)))
          this.database.write((tx) => this.retentionTracker.prune(tx), { changeSignal: 'silent' });
      } catch (error) {
        console.error('navigation retention failed; retry next interval', error);
      }
    }, DELIVERY.retentionMilliseconds);
  }
  private poll(): void {
    clearTimeout(this.pendingPoll);
    this.pendingPoll = undefined;
    try {
      const value = this.database.read((sql) => notice(sql, this.previous));
      const changed = compact(this.previous) !== compact(value.coverage);
      if (changed) {
        this.previous = value.coverage;
        this.cachedCoverageKey = `${value.coverage.epoch}:${value.coverage.revision}`;
        this.snapshotCache.clear();
        for (const stream of this.streams) stream.notify(value);
      }
      for (const stream of this.streams) stream.heartbeat();
    } catch (error) {
      console.error('navigation coverage poll failed; closing streams', error);
      for (const stream of [...this.streams]) stream.close();
    }
  }
  private cachedSnapshot(
    token: CurrentAuthority,
    request: ViewRequest,
    snapshot: () => CurrentViewSnapshot,
    streamCoverage?: () => Coverage | undefined,
  ): () => CurrentViewSnapshot {
    const requestKey = `${compact(token)}:${compact(request)}`;
    return () => {
      const current = this.database.read((sql) => coverage(sql));
      const coverageKey = `${current.epoch}:${current.revision}`;
      if (this.cachedCoverageKey !== coverageKey) {
        this.snapshotCache.clear();
        this.cachedCoverageKey = coverageKey;
      }
      const key = `${coverageKey}:${requestKey}`;
      let value = this.snapshotCache.get(key);
      if (value) {
        this.snapshotCache.delete(key);
        this.snapshotCache.set(key, value);
      } else {
        value = snapshot();
        if (
          value.coverage.epoch === current.epoch &&
          value.coverage.revision === current.revision
        ) {
          if (this.snapshotCache.size >= SNAPSHOT_CACHE_LIMIT)
            this.snapshotCache.delete(this.snapshotCache.keys().next().value!);
          this.snapshotCache.set(key, value);
        }
      }
      const held = streamCoverage?.();
      if (
        held &&
        value.coverage.epoch === held.epoch &&
        Number(value.coverage.revision) < Number(held.revision)
      ) {
        return snapshot();
      }
      return value;
    };
  }
  open(
    sink: LiveSink,
    authority: NavigationAuthority,
    token: CurrentAuthority,
    request: ViewRequest,
    snapshot: () => CurrentViewSnapshot,
    windowDeltas = false,
  ): { close(): void; rescope(request: ViewRequest, snapshot: () => CurrentViewSnapshot): void } {
    let stream: ScopedStream | undefined;
    const read = this.cachedSnapshot(token, request, snapshot, () => stream?.coverage);
    try {
      const initial = read();
      stream = new ScopedStream(
        sink,
        authority,
        token,
        request,
        initial,
        read,
        () => {
          if (stream) this.streams.delete(stream);
        },
        this.lifetime,
        windowDeltas,
      );
      if (!stream.ended) this.streams.add(stream);
    } catch (error) {
      console.error('navigation stream snapshot failed', error);
      sink.end();
    }
    return {
      close: () => stream?.close(),
      rescope: (nextRequest, next) =>
        stream?.rescope(
          nextRequest,
          this.cachedSnapshot(token, nextRequest, next, () => stream?.coverage),
        ),
    };
  }
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearTimeout(this.pendingPoll);
    this.pendingPoll = undefined;
    clearInterval(this.timer);
    clearInterval(this.retention);
    this.timer = undefined;
    this.retention = undefined;
    for (const stream of [...this.streams]) stream.close();
  }
}
