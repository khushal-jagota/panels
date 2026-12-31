import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import {
  local_action,
  model_read_facts,
  pending_advisory,
  cancelled_catalog,
} from './contracts.ts';
import { updates_beside_active_files } from './advisory.ts';
import { FifoLock } from '../runtime/state.ts';
import type {
  BackendCardSource,
  BackendInstaller,
  CommandOutcome,
  ProbeCommandOptions,
  BackendProbeEnvironment,
  BackendSnapshot,
  BackendSnapshotServiceContract,
  BackendSnapshotServiceOptions,
  BackendUpdateResult,
  CatalogAnswer,
  ModelReadFacts,
  SnapshotOptions,
} from './contracts.ts';
import { cancellable, cancellable_environment } from './cancellation.ts';
import { AccountInstallStopped, DISK_FULL, disk_is_full } from './checked_download.ts';
import { BackendCliIncompatible } from '../backends/cli_compatibility.ts';
import { with_finished_models, with_known_models, merge_card } from './logic/catalog.ts';
import { catalog_models } from './probe.ts';
import { parse_version, version_is_newer } from './logic/versions.ts';
import { person_program } from './bundled.ts';
import {
  MACHINE_CATALOG_BACKSTOP_SECONDS,
  UPDATE_COMMAND_TIMEOUT_SECONDS,
  UPDATE_OUTPUT_TAIL_MAXIMUM_CHARACTERS,
  VERSION_PROBE_TIMEOUT_SECONDS,
} from './configuration.ts';
function output_tail_of(result: CommandOutcome): string {
  return [...[result.standard_output, result.standard_error].filter(Boolean).join('\n')]
    .slice(-UPDATE_OUTPUT_TAIL_MAXIMUM_CHARACTERS)
    .join('');
}
/** Why the engine made no new copy, for an install and an update alike. */
export function stopped_because(backend_key: string, error: unknown): string {
  if (error instanceof AccountInstallStopped) return error.message;
  if (error instanceof BackendCliIncompatible) return error.without_path;
  if (disk_is_full(error)) return DISK_FULL;
  console.error(`agent install failed backend=${backend_key}`, error);
  return 'It could not finish on this machine. Try again.';
}
export function installer_failure(result: CommandOutcome): string {
  return /ENOSPC|EDQUOT|no space left on device/i.test(
    result.standard_output + result.standard_error,
  )
    ? DISK_FULL
    : `Its installer stopped with code ${result.exit_code}. Try again.`;
}
function finished_card(card: BackendSnapshot, answer: CatalogAnswer): BackendSnapshot {
  return with_finished_models(card, catalog_models(answer), answer.diagnoses);
}
export class BackendSnapshotService implements BackendSnapshotServiceContract, BackendInstaller {
  private readonly options: BackendSnapshotServiceOptions;
  private readonly now: () => Date;
  private readonly sources: ReadonlyMap<BackendInstanceId, BackendCardSource>;
  private readonly kept = new Map<BackendInstanceId, BackendSnapshot>();
  private readonly probed_at = new Map<BackendInstanceId, Date>();
  private readonly probed_against = new Map<BackendInstanceId, string>();
  private readonly probed_executable = new Map<BackendInstanceId, string>();
  /** How many reads replaced the kept card. The rest of a model read is not a new read. */
  private readonly reads = new Map<BackendInstanceId, number>();
  /** The rest of a model read whose names are already in the kept card. */
  private readonly model_reads = new Map<
    BackendInstanceId,
    { readonly stop: () => void; readonly finished: Promise<void> }
  >();
  private readonly snapshot_locks: ReadonlyMap<BackendInstanceId, FifoLock>;
  private readonly update_locks: ReadonlyMap<BackendInstanceId, FifoLock>;
  constructor(options: BackendSnapshotServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.sources = new Map(options.sources.map((source) => [source.instance_id, source]));
    this.snapshot_locks = new Map(
      options.sources.map((source) => [source.instance_id, new FifoLock()]),
    );
    this.update_locks = new Map(
      options.sources.map((source) => [source.instance_id, new FifoLock()]),
    );
  }
  retained(backend_key: BackendInstanceId): BackendSnapshot | null {
    return this.kept.get(backend_key) ?? null;
  }
  async snapshots(options: SnapshotOptions = {}): Promise<readonly BackendSnapshot[]> {
    return Promise.all(
      this.options.sources.map((source) => this.snapshot(source.instance_id, options)),
    );
  }
  private source(backend_key: BackendInstanceId): BackendCardSource {
    const source = this.sources.get(backend_key);
    if (source === undefined) throw new Error(`No backend card source for ${backend_key}`);
    return source;
  }
  async version_changed(backend_key: BackendInstanceId, signal?: AbortSignal): Promise<boolean> {
    const source = this.source(backend_key);
    const previous = this.kept.get(backend_key);
    if (!previous) return false;
    const environment = cancellable_environment(this.options.environment, signal);
    if (source.status.read_version)
      return (await source.status.read_version(environment)) !== previous.version;
    if (!source.status.version_detects_upgrade) return false;
    const executable = environment.executable_path(source.executable_name);
    if (executable === null) return previous.installed;
    if (executable !== previous.executable_path) return true;
    const outcome = await environment.run([executable, '--version'], {
      timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
      home: source.home,
    });
    return parse_version(outcome.standard_output + outcome.standard_error) !== previous.version;
  }
  async snapshot(
    backend_key: BackendInstanceId,
    options: SnapshotOptions = {},
  ): Promise<BackendSnapshot> {
    options.signal?.throwIfAborted();
    const source = this.source(backend_key);
    const environment = cancellable_environment(this.options.environment, options.signal);
    const refresh = options.refresh ?? false;
    const freshness_moved = this.freshness_has_moved(source);
    const executable_moved = this.executable_has_moved(source, environment);
    let stale = freshness_moved || executable_moved;
    if (this.options.machine_catalog && !refresh) {
      const previous = this.kept.get(backend_key);
      if (previous) {
        const backstop_expired =
          (this.now().getTime() - this.probed_at.get(backend_key)!.getTime()) / 1000 >=
          MACHINE_CATALOG_BACKSTOP_SECONDS;
        stale = stale || backstop_expired;
        if (!stale) stale = await this.version_changed(backend_key, options.signal);
      }
    }
    if (!refresh && !stale && this.kept.has(backend_key)) {
      // The home asks once more after a card with names only. The same agent answers it.
      const reading = this.options.machine_catalog && this.model_reads.get(backend_key);
      if (reading) await cancellable(reading.finished, options.signal);
      return this.kept.get(backend_key)!;
    }
    const lock = this.snapshot_locks.get(backend_key)!;
    const reads_before = this.reads.get(backend_key);
    return lock.run(async () => {
      options.signal?.throwIfAborted();
      const freshness_moved_now = this.freshness_has_moved(source);
      const executable_moved_now = this.executable_has_moved(source, environment);
      if (
        !options.after_change &&
        !(refresh && options.deadline_ms) &&
        !freshness_moved_now &&
        !executable_moved_now
      ) {
        // Share only a card that was read during the wait. A read that failed leaves the old one.
        const shared = this.kept.get(backend_key);
        if (shared && this.reads.get(backend_key) !== reads_before) return shared;
      }
      const stale_now = stale || freshness_moved_now || executable_moved_now;
      const kept = refresh || stale_now ? undefined : this.kept.get(backend_key);
      if (kept) return kept;
      const reading_at = this.now();
      const probed_against = source.status.freshness_key?.(reading_at) ?? null;
      const probed_executable = this.executable_stamp(source, environment);
      let probed: BackendSnapshot;
      let later: ModelReadFacts['later'];
      // The next read gets the lock only after this agent stopped, so two never run together.
      const stop_later = async () => {
        later?.stop();
        await later?.finished.catch(() => {});
      };
      try {
        const running = this.model_reads.get(backend_key);
        running?.stop();
        await running?.finished;
        options.signal?.throwIfAborted();
        const draft = await source.status.probe({
          environment,
          refresh,
          discover_update_advisory: refresh && (options.discover_update_advisory ?? true),
          signal: options.signal,
          deadline_ms: options.deadline_ms,
          now: reading_at,
        });
        probed = {
          backend_key,
          ...(source.profile_key ? { profile_key: source.profile_key } : {}),
          ...draft,
        };
        later = probed[model_read_facts]?.later;
        // An update or a sign-in needs the whole answer, and no agent may run beside it.
        if (later && options.after_change)
          probed = finished_card(probed, await cancellable(later.finished, options.signal));
        options.signal?.throwIfAborted();
      } catch (error) {
        await stop_later();
        // The kept card stands, but this read did not check it. The next read asks again.
        if (this.kept.has(backend_key)) this.probed_at.set(backend_key, new Date(0));
        throw error;
      }
      const replaced = this.executable_stamp(source, environment) !== probed_executable;
      if ((source.status.freshness_key?.(this.now()) ?? null) !== probed_against || replaced) {
        // What the card read moved during the probe. Never keep that card.
        const {
          model_read: _,
          [model_read_facts]: __,
          advisory_pending: ___,
          [pending_advisory]: ____,
          ...moved
        } = probed;
        await stop_later();
        return {
          ...moved,
          discard_previous: true,
          update_advisory: replaced ? null : moved.update_advisory,
          identity: null,
          available_models: [],
          reasoning_effort_options: [],
          default_model_id: null,
          default_reasoning_effort: null,
          models_complete: false,
        };
      }
      const previous = this.kept.get(backend_key);
      if (probed[cancelled_catalog]) {
        if (!options.after_change && !freshness_moved_now && !executable_moved_now && previous)
          return previous;
        return { ...probed, discard_previous: true };
      }
      if (
        stale_now &&
        !refresh &&
        !executable_moved_now &&
        previous?.version === probed.version &&
        probed.update_advisory === null
      ) {
        const advisory = previous.update_advisory;
        if (advisory != null) probed = { ...probed, update_advisory: advisory };
      }
      // After a sign-in, the old facts can belong to another account.
      if (
        !freshness_moved_now &&
        !executable_moved_now &&
        (!options.after_change || options.same_login)
      )
        probed = with_known_models(probed, previous);
      const fresh = probed;
      if (
        freshness_moved_now ||
        executable_moved_now ||
        (options.after_change && !options.same_login)
      )
        probed = { ...probed, discard_previous: true };
      probed = merge_card(probed, previous, reading_at);
      this.kept.set(backend_key, probed);
      this.reads.set(backend_key, (this.reads.get(backend_key) ?? 0) + 1);
      this.follow_model_read(source, probed);
      this.options.observed?.(source, probed);
      this.probed_at.set(backend_key, reading_at);
      if (
        probed.models_complete &&
        !probed.models_failed &&
        this.options.keep_complete_model_list
      ) {
        try {
          await this.options.keep_complete_model_list(probed);
        } catch (error) {
          console.error(`the ${backend_key} model list was not saved`, error);
        }
      }
      if (probed_against !== null) this.probed_against.set(backend_key, probed_against);
      if (probed_executable !== null) this.probed_executable.set(backend_key, probed_executable);
      // An older list says nothing about the change that this caller checks, such as a sign-in.
      return options.after_change ? fresh : probed;
    });
  }
  /** Completes the kept card, unless a newer read, login or program replaced what it describes. */
  private follow_model_read(source: BackendCardSource, card: BackendSnapshot): void {
    const key = source.instance_id;
    const later = card[model_read_facts]?.later;
    const update = card[pending_advisory];
    if (!later && !update) return;
    const finished = Promise.all([later?.finished, update])
      .then(([answer, advisory]) => {
        if (
          this.kept.get(key) !== card ||
          this.freshness_has_moved(source) ||
          this.executable_has_moved(source, this.options.environment)
        )
          return;
        const complete = answer ? finished_card(card, answer) : card;
        if (!advisory) this.kept.set(key, complete);
        else {
          const { advisory_pending: _, [pending_advisory]: __, ...rest } = complete;
          this.kept.set(key, {
            ...rest,
            ...advisory,
            update_advisory:
              advisory.advisory_failed && rest.update_advisory
                ? rest.update_advisory
                : advisory.update_advisory,
          });
        }
      })
      .catch(() => console.warn(`the rest of the ${key} model list was not read`))
      .finally(() => {
        if (this.model_reads.get(key) === reading) this.model_reads.delete(key);
      });
    const reading = { stop: () => later?.stop(), finished };
    this.model_reads.set(key, reading);
  }
  /** After a kept card had a key, an absent key ('null') still differs from it. */
  private freshness_has_moved(source: BackendCardSource): boolean {
    const against = this.probed_against.get(source.instance_id);
    if (source.status.freshness_key === undefined || against === undefined) return false;
    return (source.status.freshness_key(this.now()) ?? 'null') !== against;
  }
  /** Resolved executable path and modification time for home upgrade invalidation without spawning `--version`. */
  private executable_stamp(
    source: BackendCardSource,
    environment: BackendProbeEnvironment,
  ): string | null {
    if (!source.status.version_detects_upgrade) return null;
    const executable = environment.executable_path(source.executable_name);
    if (executable === null) return 'missing';
    const resolved = environment.real_path(executable);
    const mtime_ms = environment.modified_time_ms?.(resolved) ?? null;
    return JSON.stringify([resolved, mtime_ms]);
  }
  private executable_has_moved(
    source: BackendCardSource,
    environment: BackendProbeEnvironment,
  ): boolean {
    const previous = this.probed_executable.get(source.instance_id);
    if (previous === undefined) return false;
    return this.executable_stamp(source, environment) !== previous;
  }
  async install_backend(
    backend_key: BackendInstanceId,
    { signal, progress }: Pick<ProbeCommandOptions, 'signal' | 'progress'> = {},
  ): Promise<BackendUpdateResult> {
    const source = this.source(backend_key);
    const failed = (detail: string, output_tail = ''): BackendUpdateResult => ({
      outcome: 'failed',
      detail,
      output_tail,
    });
    return this.update_locks.get(backend_key)!.run(async () => {
      signal?.throwIfAborted();
      const { environment } = this.options;
      const read = () =>
        this.snapshot(backend_key, {
          refresh: true,
          after_change: true,
          same_login: true,
          signal,
        });
      const before = await read();
      // Whoever put it there, an agent on the machine stays as it is.
      if (before.installed)
        return { outcome: 'unchanged', detail: 'It is on this machine already.', output_tail: '' };
      if (source.account_install === undefined || !environment.install_bundled)
        return failed('Regular Staff cannot install this agent on this machine.');
      const setting = environment.broken_override?.(source.executable_name) ?? null;
      if (setting !== null)
        return failed(
          `${setting} names a program that is missing or is not this agent. Correct or remove that setting on this machine, then try again.`,
        );
      let result: CommandOutcome;
      try {
        result = await environment.install_bundled(
          source.executable_name,
          source.account_install,
          null,
          {
            timeout_seconds: UPDATE_COMMAND_TIMEOUT_SECONDS,
            home: source.home,
            signal,
            progress,
          },
        );
      } catch (error) {
        signal?.throwIfAborted();
        return failed(stopped_because(backend_key, error));
      }
      if (result.exit_code !== 0) return failed(installer_failure(result), output_tail_of(result));
      const after = await read();
      if (!after.installed)
        return failed('The install finished, but this machine does not find the agent.');
      return {
        outcome: 'succeeded',
        detail: `Installed ${after.version ?? 'the current version'}.`,
        output_tail: '',
      };
    });
  }
  /** Only a person can replace this copy, because no machine sees who uses it in a terminal. */
  private async older_person_copy(
    copy: string | null,
    version: string,
    options: ProbeCommandOptions,
  ): Promise<string | undefined> {
    const path = copy && (await person_program(copy));
    if (!path) return;
    const read = await this.options.environment
      .run([path, '--version'], { ...options, timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS })
      .catch(() => null);
    const own = read && parse_version(read.standard_output + read.standard_error);
    if (own && version_is_newer(version, own))
      return `The copy that you start in a terminal is still ${own}. Update it there if you want the new version.`;
  }
  async update_backend(
    backend_key: BackendInstanceId,
    options: { signal?: AbortSignal } = {},
  ): Promise<BackendUpdateResult> {
    const source = this.source(backend_key);
    return this.update_locks.get(backend_key)!.run(async () => {
      options.signal?.throwIfAborted();
      const before = await this.snapshot(backend_key, {
        refresh: true,
        after_change: true,
        same_login: true,
        ...options,
      });
      const advisory = before.update_advisory;
      const unavailable = 'There is no update Regular Staff can run for this backend.';
      if (!before.installed)
        return { outcome: 'failed', detail: before.diagnoses[0] ?? unavailable, output_tail: '' };
      if (advisory === null) return { outcome: 'failed', detail: unavailable, output_tail: '' };
      if (advisory.update_command === null)
        return { outcome: 'failed', detail: advisory.detail, output_tail: '' };
      const environment = this.options.environment;
      const action = advisory[local_action];
      const local = action && 'command' in action ? action.command : undefined;
      const run_options = {
        timeout_seconds: UPDATE_COMMAND_TIMEOUT_SECONDS,
        home: source.home,
        signal: options.signal,
      };
      const command = local ?? advisory.update_command;
      const bundled = action && 'source' in action ? action : undefined;
      if (bundled && !environment.install_bundled)
        return { outcome: 'failed', detail: unavailable, output_tail: '' };
      const run = () =>
        bundled
          ? environment.install_bundled!(
              source.executable_name,
              bundled.source,
              before,
              run_options,
            )
          : environment.run(command, run_options);
      let result: CommandOutcome;
      try {
        result = this.options.write_program
          ? await this.options.write_program(
              backend_key,
              options.signal ?? new AbortController().signal,
              run,
              !!bundled || updates_beside_active_files(advisory),
            )
          : await run();
      } catch (error) {
        options.signal?.throwIfAborted();
        if (action && 'source' in action)
          return {
            outcome: 'failed',
            detail: stopped_because(backend_key, error),
            output_tail: '',
          };
        result = {
          exit_code: -1,
          standard_output: '',
          standard_error: 'The update could not finish on this machine.',
        };
      }
      // Never pass an administrator's command output across the machine boundary.
      const output_tail = local ? '' : output_tail_of(result);
      const after = await this.snapshot(backend_key, {
        refresh: true,
        after_change: true,
        same_login: true,
        ...options,
      });
      if (result.exit_code !== 0)
        return {
          outcome: 'failed',
          detail:
            action && 'source' in action
              ? installer_failure(result)
              : `The update command exited with code ${result.exit_code}.`,
          output_tail,
        };
      if (!after.installed || after.version === null)
        return {
          outcome: 'failed',
          detail: 'The installed version could not be checked after the update.',
          output_tail,
        };
      if (after.version !== before.version) {
        const person_copy =
          bundled &&
          (await this.older_person_copy(after.executable_path, after.version, run_options));
        return {
          outcome: 'succeeded',
          detail: `Updated to ${after.version}.${person_copy ? ` ${person_copy}` : ''}`,
          ...(person_copy ? { person_copy } : {}),
          output_tail,
        };
      }
      return {
        outcome: 'unchanged',
        detail: `The update command finished, but the installed version is still ${before.version ?? 'unknown'}.`,
        output_tail,
      };
    });
  }
}
