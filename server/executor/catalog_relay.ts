import { identity } from '../conversation/snapshot/identity.ts';
import { merge_card } from '../conversation/snapshot/logic/catalog.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { machine_backend_ids, machine_can_run, machine_driver_kinds } from './machine_drivers.ts';
import type { Database } from '../core/database/contracts.ts';
import { home_answers_for } from '../agent_sign_ins/index.ts';
import { card_from_home } from '../cloud/offered_cards.ts';
import { is_os_error } from '../core/system_errors.ts';
import { inspect } from 'node:util';
import {
  keep_backend_card_failure,
  read_backend_card,
  save_machine_model_list,
} from '../conversation/backend_state.ts';
import type { BackendSnapshot, SnapshotOptions } from '../conversation/snapshot/contracts.ts';
import type { RemoteCatalogSource } from '../conversation/model_resolution/contracts.ts';
import { observe_shutdown, is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_executor_wait } from './home_mailbox.ts';
import type { SqliteCommandMailbox } from './home_mailbox.ts';
import type { MachinePresenceService } from './home_presence.ts';
import { MODEL_LIST_LIMIT_SECONDS, CATALOG_CLEANUP_SECONDS } from './configuration.ts';
import { CommandSettlementReason } from './contracts.ts';
import { decode_json, ExecutorValidationError } from './protocol.ts';

export const MACHINE_AWAY_DIAGNOSIS = 'The machine is away.';
export const CARD_REREAD_AFTER_MS = 60_000;
export interface CatalogRunAuthority {
  owns_conversation(conversation_id: string): boolean;
}
type Presence = Pick<MachinePresenceService, 'current_identity' | 'is_present' | 'machine_id'>;
type Mailbox = Pick<
  SqliteCommandMailbox,
  'put_model_list_request' | 'wait_result' | 'withdraw_waiting'
>;
interface CatalogRead {
  readonly refresh: boolean;
  /** Set for the one ordinary read that collects the rest of a card with names only. */
  readonly follow_up: boolean;
  readonly controller: AbortController;
  readonly promise: Promise<BackendSnapshot>;
}
interface CatalogCleanup {
  readonly controller: AbortController;
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
}
function aborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason;
}
function cancelled(): DOMException {
  return new DOMException('Executor catalog read cancelled.', 'AbortError');
}
export class HomeCatalogRelay implements RemoteCatalogSource {
  readonly machine_id: string;
  private readonly tasks = new Map<BackendInstanceId, CatalogRead>();
  // The home can request every card at once. Leave room for a slow tool without launching all of them.
  private readonly active_reads = new Set<Promise<BackendSnapshot>>();
  private readonly operations = new Set<Promise<BackendSnapshot>>();
  private closed = false;
  private shutdown_deadline: number | null = null;
  private readonly cleanups = new Set<CatalogCleanup>();
  private readonly cleanup_failures = new Set<unknown>();
  private resolve_completion!: () => void;
  private reject_completion!: (error: unknown) => void;
  private readonly completion = new Promise<void>((resolve, reject) => {
    this.resolve_completion = resolve;
    this.reject_completion = reject;
  });
  private readonly database: Database;
  readonly runs: CatalogRunAuthority;
  readonly presence: Presence;
  readonly mailbox: Mailbox;
  constructor(database: Database, runs: CatalogRunAuthority, presence: Presence, mailbox: Mailbox) {
    this.database = database;
    this.machine_id = presence.machine_id;
    this.runs = runs;
    this.presence = presence;
    this.mailbox = mailbox;
    void this.completion.catch(() => {});
  }
  get identity() {
    return this.presence.current_identity();
  }
  get ready(): boolean {
    return this.presence.is_present();
  }
  owns_conversation(conversation_id: string): boolean {
    return this.runs.owns_conversation(conversation_id);
  }
  private admit(): void {
    if (this.closed) throw new ServerLifecycleError('Executor catalog relay is closed.');
  }
  retained(backend_key: BackendInstanceId): BackendSnapshot | null {
    this.admit();
    const row = this.database.read((sql) =>
      sql.get<{ snapshot_json: string }>(
        'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
        [this.machine_id, backend_key],
      ),
    );
    return row ? this.decode(row.snapshot_json) : null;
  }
  private decode(body: string): BackendSnapshot {
    return decode_machine_snapshot(body);
  }

  async snapshot(
    backend_key: BackendInstanceId,
    options: SnapshotOptions = {},
  ): Promise<BackendSnapshot> {
    this.admit();
    const { refresh = false, signal } = options;
    if (signal?.aborted) throw signal.reason ?? cancelled();
    // A cached name cannot outlive the machine configuration that advertised it.
    if (
      built_in_driver_of(backend_key)?.client.machine_named &&
      !this.database.read((sql) =>
        machine_can_run(machine_driver_kinds(sql, this.machine_id), backend_key),
      )
    )
      return empty_machine_snapshot(backend_key);
    let kept = this.retained(backend_key);
    if (options.signed_out && kept) {
      this.tasks.get(backend_key)?.controller.abort(cancelled());
      this.tasks.delete(backend_key);
      const signed_out = {
        ...empty_machine_snapshot(backend_key),
        installed: kept.installed,
        version: kept.version,
        executable_path: kept.executable_path,
        profile_key: kept.profile_key,
        identity: identity('unauthenticated'),
        login_good_at: new Date().toISOString(),
        diagnoses: [],
      };
      this.database.write((tx) => save_machine_model_list(tx, this.machine_id, signed_out));
      kept = signed_out;
    }
    if (!this.presence.is_present()) {
      const answer = this.answer(backend_key, kept);
      return { ...answer, diagnoses: [...answer.diagnoses, MACHINE_AWAY_DIAGNOSIS] };
    }
    if (kept !== null && !refresh) {
      if (!this.tasks.has(backend_key) && this.card_is_old(backend_key))
        this.start_read(backend_key, false);
      return kept;
    }
    if (refresh && options.after_change) {
      this.tasks.get(backend_key)?.controller.abort(cancelled());
      this.tasks.delete(backend_key);
    }
    let active = this.shared_read(backend_key, refresh);
    if (active && refresh && !active.refresh) {
      try {
        await observe_executor_wait(active.promise, signal);
      } catch (error) {
        if (!active.controller.signal.aborted) throw error;
        if (signal?.aborted) throw signal.reason ?? cancelled();
      }
      this.admit();
      active = this.shared_read(backend_key, refresh);
    }
    const pending = active ?? this.start_read(backend_key, refresh);
    try {
      const result = await observe_executor_wait(pending.promise, signal);
      // Settings asks for update information. Versioned pickers receive the saved change live.
      if (result.advisory_pending && options.discover_update_advisory) {
        const follow = this.tasks.get(backend_key);
        if (follow?.follow_up) return await observe_executor_wait(follow.promise, signal);
        return this.retained(backend_key) ?? result;
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? cancelled();
      if (pending.controller.signal.aborted && !this.closed) {
        const next = this.tasks.get(backend_key);
        if (next !== undefined && next !== pending)
          return await observe_executor_wait(next.promise, signal);
        return this.answer(backend_key, this.retained(backend_key));
      }
      throw error;
    }
  }
  /** The rest of an older read cannot answer a refresh, so a refresh ends it. */
  private shared_read(backend_key: BackendInstanceId, refresh: boolean): CatalogRead | undefined {
    const active = this.tasks.get(backend_key);
    if (!active?.follow_up || !refresh) return active;
    active.controller.abort(cancelled());
    this.tasks.delete(backend_key);
    return undefined;
  }
  private card_is_old(backend_key: BackendInstanceId): boolean {
    const { read_at, refresh_failure } = this.database.read((sql) =>
      read_backend_card(sql, this.machine_id, backend_key),
    );
    const last_asked = Math.max(read_at?.getTime() ?? 0, refresh_failure?.failed_at.getTime() ?? 0);
    return Date.now() - last_asked >= CARD_REREAD_AFTER_MS;
  }
  private start_read(
    backend_key: BackendInstanceId,
    refresh: boolean,
    follow_up_by_ms?: number,
  ): CatalogRead {
    this.admit();
    const controller = new AbortController();
    const by_ms = follow_up_by_ms ?? performance.now() + MODEL_LIST_LIMIT_SECONDS * 1000;
    // Only the machine's own answer to this command counts. A saved card can still say `pending`.
    let names_only = false;
    const promise = this.with_slot(controller.signal, () =>
      this.read(backend_key, refresh, controller.signal, by_ms, (snapshot) => {
        names_only = snapshot.model_read === 'pending' || !!snapshot.advisory_pending;
      }),
    );
    const follow_up = follow_up_by_ms !== undefined;
    const pending = { refresh, follow_up, controller, promise };
    this.tasks.set(backend_key, pending);
    this.operations.add(promise);
    const discard = () => {
      this.operations.delete(promise);
      if (this.tasks.get(backend_key) === pending) this.tasks.delete(backend_key);
    };
    // One observer owns a background rejection even when a cached picker returns early.
    const collect_rest = () => {
      const current = this.tasks.get(backend_key) === pending;
      discard();
      if (names_only && !follow_up && current && !controller.signal.aborted && !this.closed)
        this.start_read(backend_key, false, by_ms);
    };
    void promise.then(collect_rest, (error) => {
      discard();
      if (!is_shutdown_business_cancellation(error)) console.warn(error);
    });
    return pending;
  }
  private async with_slot(signal: AbortSignal, read: () => Promise<BackendSnapshot>) {
    while (this.active_reads.size >= 3) {
      await observe_executor_wait(
        Promise.race([...this.active_reads].map((job) => job.catch(() => null))),
        signal,
      );
    }
    aborted(signal);
    const job = read();
    this.active_reads.add(job);
    try {
      return await job;
    } finally {
      this.active_reads.delete(job);
    }
  }
  private async read(
    backend_key: BackendInstanceId,
    refresh: boolean,
    signal: AbortSignal,
    by_ms: number,
    answered: (snapshot: BackendSnapshot) => void,
  ): Promise<BackendSnapshot> {
    if (this.database.read((sql) => home_answers_for(sql, this.machine_id, backend_key)))
      return this.read_from_home(backend_key, signal);
    let command_id: string | null = null;
    let timed_out = false;
    let failure = 'The agent did not answer in time, or its model list could not be read.';
    let cleanup: CatalogCleanup | null = null;
    const start_cleanup = () => (cleanup ??= this.begin_cleanup());
    signal.addEventListener('abort', start_cleanup, { once: true });
    if (signal.aborted) start_cleanup();
    try {
      // Observe the admitted put itself so cancellation cannot hide its committed row ID.
      if (performance.now() >= by_ms)
        throw new ExecutorValidationError('The machine did not answer in time.');
      const command = await this.mailbox.put_model_list_request({ backend_key, refresh });
      command_id = command.command_id;
      aborted(signal);
      const wait_seconds = Math.max(0, (by_ms - performance.now()) / 1000);
      const result = await this.mailbox.wait_result(command.command_id, wait_seconds, { signal });
      aborted(signal);
      if (result === null) {
        timed_out = true;
        failure = 'The machine did not answer in time.';
      } else if (result.model_list !== null && result.model_list !== undefined) {
        const snapshot = this.decode(JSON.stringify(result.model_list));
        if (snapshot.backend_key !== backend_key)
          throw new ExecutorValidationError('unexpected machine snapshot');
        answered(snapshot);
        return this.keep(backend_key, snapshot);
      }
    } catch (error) {
      if (!is_os_error(error) && !(error instanceof ExecutorValidationError)) throw error;
      failure = is_os_error(error)
        ? 'The machine could not be reached.'
        : "The machine's answer could not be read.";
      console.warn(
        `Machine ${this.machine_id}: the ${backend_key} model list was not read: ${inspect(error)}`,
      );
    } finally {
      signal.removeEventListener('abort', start_cleanup);
      if (command_id !== null && (timed_out || signal.aborted)) {
        const owned_cleanup = start_cleanup();
        try {
          aborted(owned_cleanup.controller.signal);
          await this.mailbox.withdraw_waiting(
            command_id,
            CommandSettlementReason.model_list_limit_passed,
            { signal: owned_cleanup.controller.signal },
          );
          this.cap_cleanup(owned_cleanup, owned_cleanup.deadline);
          aborted(owned_cleanup.controller.signal);
        } catch (error) {
          // The mailbox observer wraps non-business reasons; keep cleanup failure visible at
          // stop.
          const failure = owned_cleanup.controller.signal.aborted
            ? owned_cleanup.controller.signal.reason
            : error;
          this.cleanup_failures.add(failure);
          throw failure;
        } finally {
          this.finish_cleanup(owned_cleanup);
        }
      } else if (cleanup !== null) this.finish_cleanup(cleanup);
    }
    aborted(signal);
    this.admit();
    this.database.write((tx) =>
      keep_backend_card_failure(tx, this.machine_id, backend_key, failure),
    );
    return this.answer(backend_key, this.retained(backend_key));
  }
  /** The machine cannot ask for the sign-in of an agent that does not work there. */
  private async read_from_home(
    backend_key: BackendInstanceId,
    signal: AbortSignal,
  ): Promise<BackendSnapshot> {
    const card = await card_from_home(this.database, backend_key).catch(() => null);
    aborted(signal);
    if (card !== null) return this.keep(backend_key, card);
    this.admit();
    this.database.write((tx) =>
      keep_backend_card_failure(
        tx,
        this.machine_id,
        backend_key,
        'The home could not read the models of this agent.',
      ),
    );
    return this.answer(backend_key, this.retained(backend_key));
  }
  private begin_cleanup(): CatalogCleanup {
    const cleanup = {
      controller: new AbortController(),
      deadline: performance.now() / 1000 + CATALOG_CLEANUP_SECONDS,
    };
    this.cleanups.add(cleanup);
    this.cap_cleanup(cleanup, this.shutdown_deadline ?? cleanup.deadline);
    return cleanup;
  }
  private cap_cleanup(cleanup: CatalogCleanup, deadline: number): void {
    cleanup.deadline = Math.min(cleanup.deadline, deadline);
    clearTimeout(cleanup.timer);
    if (cleanup.controller.signal.aborted) return;
    const expire = () =>
      cleanup.controller.abort(
        new ShutdownDeadlineExceeded(
          ['executor catalog cleanup'],
          'Catalog command withdrawal did not finish before its cleanup deadline.',
        ),
      );
    const remaining = cleanup.deadline * 1000 - performance.now();
    if (remaining <= 0) expire();
    else cleanup.timer = setTimeout(expire, remaining);
  }
  private finish_cleanup(cleanup: CatalogCleanup): void {
    clearTimeout(cleanup.timer);
    this.cleanups.delete(cleanup);
  }
  private keep(backend_key: BackendInstanceId, snapshot: BackendSnapshot): BackendSnapshot {
    this.admit();
    const previous = this.retained(backend_key);
    const saved_at =
      previous &&
      this.database
        .read((sql) => read_backend_card(sql, this.machine_id, backend_key).read_at)
        ?.toISOString();
    const before =
      previous && saved_at
        ? {
            ...previous,
            ...(previous.identity && !previous.login_good_at && !previous.login_failed
              ? { login_good_at: saved_at }
              : {}),
            ...(previous.available_models.length &&
            !previous.models_good_at &&
            !previous.models_failed
              ? { models_good_at: saved_at }
              : {}),
          }
        : previous;
    snapshot = merge_card(snapshot, before, new Date());
    this.database.write((tx) => save_machine_model_list(tx, this.machine_id, snapshot));
    return snapshot;
  }
  private answer(backend_key: BackendInstanceId, kept: BackendSnapshot | null): BackendSnapshot {
    return kept ?? empty_machine_snapshot(backend_key);
  }

  private connection = 0;
  connected(): void {
    if (this.closed) return;
    const driver_kinds = this.database.read((sql) => machine_driver_kinds(sql, this.machine_id));
    const connection = ++this.connection;
    for (const task of this.tasks.values()) task.controller.abort(cancelled());
    this.tasks.clear();
    const refresh = async () => {
      for (const backend of machine_backend_ids(driver_kinds)) {
        if (this.closed || this.connection !== connection || !this.presence.is_present()) return;
        if (this.tasks.has(backend)) continue;
        // A recent saved card still needs the machine's file and account freshness checks.
        await this.start_read(backend, this.card_is_old(backend)).promise.catch(() => {});
      }
    };
    void refresh();
  }
  stop(options: StopOptions): Promise<void> {
    this.shutdown_deadline = Math.min(this.shutdown_deadline ?? options.deadline, options.deadline);
    for (const cleanup of this.cleanups) this.cap_cleanup(cleanup, this.shutdown_deadline);
    if (!this.closed) {
      this.closed = true;
      for (const pending of this.tasks.values()) pending.controller.abort(cancelled());
      const drain = Promise.allSettled([...this.operations]).then((results) => {
        const failures = new Set(this.cleanup_failures);
        for (const result of results)
          if (result.status === 'rejected' && !is_shutdown_business_cancellation(result.reason))
            failures.add(result.reason);
        if (failures.size) throw new AggregateError([...failures], 'Catalog shutdown failed.');
      });
      void drain.then(this.resolve_completion, this.reject_completion);
    }
    return observe_shutdown(
      this.completion,
      options,
      'Executor catalog reads remain unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.completion;
  }
}

export function empty_machine_snapshot(
  backend_key: BackendInstanceId,
  diagnosis = 'No model list has been read from the machine yet.',
): BackendSnapshot {
  return {
    backend_key,
    installed: false,
    executable_path: null,
    version: null,
    identity: null,
    available_models: [],
    reasoning_effort_options: [],
    default_model_id: null,
    default_reasoning_effort: null,
    update_advisory: null,
    diagnoses: [diagnosis],
    models_complete: false,
  };
}

export function decode_machine_snapshot(body: string): BackendSnapshot {
  const value = decode_json(body, 'BackendSnapshot');
  return {
    ...value,
    backend_key: parse_backend_instance_id(value.backend_key),
    identity:
      value.identity === null
        ? null
        : {
            ...value.identity,
            account_label: value.identity.account_label ?? null,
            detail: value.identity.detail ?? null,
            login_command: value.identity.login_command ?? null,
          },
    available_models: value.available_models.map((model) => ({
      ...model,
      display_name: model.display_name ?? null,
      detail: model.detail ?? null,
      reasoning_effort_options: model.reasoning_effort_options ?? null,
      selected_variant: model.selected_variant ?? null,
      version: model.version ?? [],
      resolved_model_id: model.resolved_model_id ?? null,
    })),
    models_complete: value.models_complete ?? false,
  };
}
