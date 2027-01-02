import { read_account } from '../conversation/account_readings/index.ts';
import { identity } from '../conversation/snapshot/identity.ts';
import { merge_card } from '../conversation/snapshot/logic/catalog.ts';
import { empty_machine_snapshot, decode_machine_snapshot } from './backend_snapshot.ts';
export { empty_machine_snapshot } from './backend_snapshot.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import {
  machine_backend_ids,
  machine_can_run,
  machine_driver_kinds,
  machine_takes_accounts,
} from './machine_drivers.ts';
import { MACHINE_CODE_OLD } from '../ticket_workspaces/start_failures.ts';
import { account_is_removed, signed_in_accounts } from '../agent_accounts/index.ts';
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
import type {
  BackendSnapshot,
  AccountSnapshotOptions,
} from '../conversation/snapshot/contracts.ts';
import type { RemoteCatalogSource } from '../conversation/model_resolution/contracts.ts';
import { observe_shutdown, is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_executor_wait } from './home_mailbox.ts';
import type { SqliteCommandMailbox } from './home_mailbox.ts';
import type { MachinePresenceService } from './home_presence.ts';
import { MODEL_LIST_LIMIT_SECONDS, CATALOG_CLEANUP_SECONDS } from './configuration.ts';
import { CommandSettlementReason } from './contracts.ts';
import { ExecutorValidationError } from './protocol.ts';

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
const task_key = (backend_key: string, account_id: string) => `${backend_key}/${account_id}`;
function aborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason;
}
function cancelled(): DOMException {
  return new DOMException('Executor catalog read cancelled.', 'AbortError');
}
export class HomeCatalogRelay implements RemoteCatalogSource {
  readonly machine_id: string;
  private reconnect_reads?: Set<string>;
  /** One read for each account. */
  private readonly tasks = new Map<string, CatalogRead>();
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
  retained(backend_key: BackendInstanceId, account_id: string): BackendSnapshot | null {
    this.admit();
    return this.database.read(
      (sql) => read_account(sql, { machine_id: this.machine_id, backend_key, account_id }).snapshot,
    );
  }
  private decode(body: string): BackendSnapshot {
    return decode_machine_snapshot(body);
  }

  async snapshot(
    backend_key: BackendInstanceId,
    options: AccountSnapshotOptions,
  ): Promise<BackendSnapshot> {
    this.admit();
    const { refresh = false, signal, account_id } = options;
    const task = task_key(backend_key, account_id);
    if (signal?.aborted) throw signal.reason ?? cancelled();
    // A cached name cannot outlive the machine configuration that advertised it.
    if (
      built_in_driver_of(backend_key)?.client.machine_named &&
      !this.database.read((sql) =>
        machine_can_run(machine_driver_kinds(sql, this.machine_id), backend_key),
      )
    )
      return empty_machine_snapshot(backend_key);
    // An older machine would answer for its own login.
    if (account_id !== backend_key && !this.takes_accounts())
      return empty_machine_snapshot(backend_key, MACHINE_CODE_OLD);
    let kept = this.retained(backend_key, account_id);
    if (options.signed_out && kept) {
      this.tasks.get(task)?.controller.abort(cancelled());
      this.tasks.delete(task);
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
      this.database.write((tx) =>
        save_machine_model_list(tx, this.machine_id, signed_out, account_id),
      );
      kept = signed_out;
    }
    if (!this.presence.is_present()) {
      const answer = this.answer(backend_key, kept);
      return { ...answer, diagnoses: [...answer.diagnoses, MACHINE_AWAY_DIAGNOSIS] };
    }
    if (kept !== null && !refresh) {
      if (!this.tasks.has(task) && this.card_is_old(backend_key, account_id))
        this.start_read(backend_key, account_id, !!kept.models_failed);
      return kept;
    }
    if (refresh && (options.after_change || this.tasks.get(task)?.follow_up)) {
      this.tasks.get(task)?.controller.abort(cancelled());
      this.tasks.delete(task);
    }
    const pending = this.tasks.get(task) ?? this.start_read(backend_key, account_id, refresh);
    try {
      const result = await observe_executor_wait(pending.promise, signal);
      // Settings asks for update information. Versioned pickers receive the saved change live.
      if (result.advisory_pending && options.discover_update_advisory) {
        const follow = this.tasks.get(task);
        if (follow?.follow_up) return await observe_executor_wait(follow.promise, signal);
        return this.retained(backend_key, account_id) ?? result;
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? cancelled();
      if (pending.controller.signal.aborted && !this.closed) {
        const next = this.tasks.get(task);
        if (next !== undefined && next !== pending)
          return await observe_executor_wait(next.promise, signal);
        return this.answer(backend_key, this.retained(backend_key, account_id));
      }
      throw error;
    }
  }
  reading(backend_key: string, account_id: string): boolean {
    const active = this.tasks.get(task_key(backend_key, account_id));
    return !!active && !active.follow_up && !active.controller.signal.aborted;
  }
  private card_is_old(backend_key: BackendInstanceId, account_id: string): boolean {
    const { read_at, refresh_failure } = this.database.read((sql) =>
      read_backend_card(sql, this.machine_id, backend_key, account_id),
    );
    const last_asked = Math.max(read_at?.getTime() ?? 0, refresh_failure?.failed_at.getTime() ?? 0);
    return Date.now() - last_asked >= CARD_REREAD_AFTER_MS;
  }
  private start_read(
    backend_key: BackendInstanceId,
    account_id: string,
    refresh: boolean,
    follow_up_by_ms?: number,
  ): CatalogRead {
    this.admit();
    const task = task_key(backend_key, account_id);
    const controller = new AbortController();
    let by_ms = follow_up_by_ms;
    // Only the machine's own answer to this command counts. A saved card can still say `pending`.
    let names_only = false;
    const promise = this.with_slot(controller.signal, () =>
      this.read(
        backend_key,
        account_id,
        refresh,
        controller.signal,
        (by_ms ??= performance.now() + MODEL_LIST_LIMIT_SECONDS * 1000),
        (snapshot) => {
          names_only = snapshot.model_read === 'pending' || !!snapshot.advisory_pending;
        },
      ),
    );
    const follow_up = follow_up_by_ms !== undefined;
    const pending = { follow_up, controller, promise };
    this.reconnect_reads?.add(task);
    this.tasks.set(task, pending);
    this.operations.add(promise);
    const discard = () => {
      this.operations.delete(promise);
      if (this.tasks.get(task) === pending) this.tasks.delete(task);
    };
    // One observer owns a background rejection even when a cached picker returns early.
    const collect_rest = () => {
      const current = this.tasks.get(task) === pending;
      discard();
      if (names_only && !follow_up && current && !controller.signal.aborted && !this.closed)
        this.start_read(backend_key, account_id, false, by_ms);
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
    account_id: string,
    refresh: boolean,
    signal: AbortSignal,
    by_ms: number,
    answered: (snapshot: BackendSnapshot) => void,
  ): Promise<BackendSnapshot> {
    if (
      this.database.read((sql) => home_answers_for(sql, this.machine_id, backend_key, account_id))
    )
      return this.read_from_home(backend_key, account_id, signal);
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
      const command = await this.mailbox.put_model_list_request({
        backend_key,
        refresh,
        ...(account_id === backend_key ? {} : { account_id }),
      });
      command_id = command.command_id;
      aborted(signal);
      const wait_seconds = Math.max(0, (by_ms - performance.now()) / 1000);
      const result = await this.mailbox.wait_result(command.command_id, wait_seconds, { signal });
      aborted(signal);
      if (
        account_id !== backend_key &&
        this.database.read((sql) => account_is_removed(sql, account_id))
      )
        return empty_machine_snapshot(backend_key);
      if (result === null) {
        timed_out = true;
        failure = 'The machine did not answer in time.';
      } else if (result.model_list !== null && result.model_list !== undefined) {
        const snapshot = this.decode(JSON.stringify(result.model_list));
        if (snapshot.backend_key !== backend_key)
          throw new ExecutorValidationError('unexpected machine snapshot');
        answered(snapshot);
        return this.keep(backend_key, account_id, snapshot);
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
    const kept = this.retained(backend_key, account_id);
    // A machine without the login of an added account gives no answer. That is no failed read.
    if (kept === null && account_id !== backend_key)
      return empty_machine_snapshot(backend_key, failure);
    this.database.write((tx) =>
      keep_backend_card_failure(tx, this.machine_id, backend_key, failure, account_id),
    );
    return this.answer(backend_key, this.retained(backend_key, account_id));
  }
  /** The machine cannot ask for the sign-in of an agent that does not work there. */
  private async read_from_home(
    backend_key: BackendInstanceId,
    account_id: string,
    signal: AbortSignal,
  ): Promise<BackendSnapshot> {
    const card = await card_from_home(this.database, backend_key, account_id).catch(() => null);
    aborted(signal);
    if (card !== null) return this.keep(backend_key, account_id, card);
    this.admit();
    this.database.write((tx) =>
      keep_backend_card_failure(
        tx,
        this.machine_id,
        backend_key,
        'The home could not read the models of this agent.',
        account_id,
      ),
    );
    return this.answer(backend_key, this.retained(backend_key, account_id));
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
  private keep(
    backend_key: BackendInstanceId,
    account_id: string,
    snapshot: BackendSnapshot,
  ): BackendSnapshot {
    this.admit();
    const previous = this.retained(backend_key, account_id);
    const saved_at =
      previous &&
      this.database
        .read((sql) => read_backend_card(sql, this.machine_id, backend_key, account_id).read_at)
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
    this.database.write((tx) => save_machine_model_list(tx, this.machine_id, snapshot, account_id));
    return snapshot;
  }
  private answer(backend_key: BackendInstanceId, kept: BackendSnapshot | null): BackendSnapshot {
    return kept ?? empty_machine_snapshot(backend_key);
  }

  private takes_accounts(): boolean {
    return this.database.read((sql) => machine_takes_accounts(sql, this.machine_id));
  }
  /** The first account, and the added ones that this machine has signed in. */
  private read_accounts(backend_key: BackendInstanceId): string[] {
    if (!this.takes_accounts()) return [backend_key];
    const added = this.database.read((sql) =>
      signed_in_accounts(sql, this.machine_id, backend_key),
    );
    return [backend_key, ...added];
  }
  connected(): void {
    if (this.closed) return;
    const driver_kinds = this.database.read((sql) => machine_driver_kinds(sql, this.machine_id));
    for (const task of this.tasks.values()) task.controller.abort(cancelled());
    this.tasks.clear();
    // Leave two slots free. A picker can start a later read now and satisfy this round.
    const started = new Set<string>();
    this.reconnect_reads = started;
    const refresh = async () => {
      for (const backend of machine_backend_ids(driver_kinds)) {
        for (const account_id of this.read_accounts(backend)) {
          if (this.closed || this.reconnect_reads !== started || !this.presence.is_present())
            return;
          const task = task_key(backend, account_id);
          if (started.has(task)) continue;
          const read = this.start_read(backend, account_id, this.card_is_old(backend, account_id));
          await read.promise.catch(() => {});
          if (this.closed || this.reconnect_reads !== started) return;
          const rest = this.tasks.get(task);
          if (rest?.follow_up) {
            await rest.promise.catch(() => {});
            if (this.closed || this.reconnect_reads !== started) return;
          }
        }
      }
    };
    void refresh().finally(() => {
      if (this.reconnect_reads === started) this.reconnect_reads = undefined;
    });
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
