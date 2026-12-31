import { LostSignIns } from './lost_sign_ins.ts';
import { AgentProgramUpdates, program_targets } from './agent_programs.ts';
import type { BackendHttpRuntime } from '../../conversation/snapshot/contracts.ts';
import { is_cloud_computer } from '../../cloud/data.ts';
import { has_home_credential } from '../../machines/executor_credentials.ts';
import { memory_backup } from '../../memory/backup.ts';
import { ProgramsAreDamaged } from '../../memory/brain/programs.ts';
import {
  memory_copy_fits,
  require_snapshot_space,
  SnapshotSpaceShortage,
} from './installer/snapshot_space.ts';
import { holdDatabaseSnapshot } from '../../core/database/index.ts';
import { stage_matches } from '../backup/stopped_check.ts';
import { is_staged_copy, remove_staged_copies } from '../backup/capture.ts';
import { with_installer_lock } from '../write_admission.ts';
import { selected_release } from './installer/selection.ts';
import { next_recovery_action } from './logic/recovery.ts';
import { read_recovery_facts } from './recovery.ts';
import { request_control } from '../../lifecycle/control.ts';
import { assert_installer_path } from './installer/configuration.ts';
import { home_machine_id } from '../../machines/home.ts';
import { randomUUID } from 'node:crypto';
import { lstatSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolved_path } from '../paths.ts';
import type { WriteAdmission } from '../write_admission.ts';
import type { ChangeSignal } from '../../core/changes/index.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { observe_shutdown } from '../../conversation/shutdown.ts';
import { build_worker_runtime_definitions } from '../../worker_types/configuration.ts';
import { read_definitions } from '../../worker_types/store.ts';
import {
  audit_ticket_registry_integrity,
  TicketIntegrityAuditFailure,
} from '../../tickets/data/index.ts';
import {
  FileUpdateAttemptStore,
  SETTLED_ATTEMPT_STATES,
  UpdateConflict,
  utc_now,
} from './attempts.ts';
import { add_seconds, instant, resolve } from './logic/experience.ts';
import {
  ATTEMPT_OBSERVER_SECONDS,
  PROGRAM_CHECK_SECONDS,
  INSTALLER_START_SECONDS,
  MEMORY_PROGRAMS_FIRST_WAIT_SECONDS,
  MEMORY_PROGRAMS_LONGEST_WAIT_SECONDS,
  STAGED_APP_PREFIX,
  UPDATE_AVAILABILITY_REFRESH_SECONDS,
  UPDATE_CHECK_QUIET_SECONDS,
  UPDATE_CONFIRMATION_SECONDS,
  UPDATE_HEALTH_TIMEOUT_SECONDS,
  UPDATE_SEND_DRAIN_SECONDS,
} from './configuration.ts';
import { install_deadline_seconds, press_deadline_seconds } from './logic/install_deadline.ts';
import type {
  InstallerOperations,
  MachineUpdateState,
  UpdateInterruption,
  MachineUpdateOperations,
  PublishedUpdate,
  ReleaseStaging,
  UpdateAttempt,
  UpdateAttemptState,
  UpdateConfirmation,
  UpdateProvider,
  UpdateRuntimeContext,
  UpdateStatus,
} from './contracts.ts';
import type { ClientIdentity } from '../../client_versions/contracts.ts';
import { RELEASE_PAGE_SEEN } from './release_page.ts';
import { UntrustedRelease } from '../release/source.ts';
import { UpdateProviderUnavailable } from './contracts.ts';

export const RESTARTED_DETAIL =
  'Regular Staff restarted before the update began, so nothing changed.';
const states = (...values: UpdateAttemptState[]): ReadonlySet<UpdateAttemptState> =>
  new Set(values);
const epoch = instant('1970-01-01T00:00:00+00:00');
const timestamp = (seconds: number): string => add_seconds(epoch, seconds).iso;

export interface UpdateServiceOptions {
  backends?: BackendHttpRuntime;
  provider: UpdateProvider | null;
  attempts: FileUpdateAttemptStore;
  runtime: UpdateRuntimeContext;
  changes: Pick<ChangeSignal, 'emit'>;
  current_root: string;
  database: string;
  backup_directory: string;
  current_app_sha: string | null;
  health_url: string;
  service_unit: string;
  staging: ReleaseStaging;
  installer: InstallerOperations;
  machine_updates: MachineUpdateOperations;
  write_admission?: WriteAdmission;
  install_refusal?: () => string | null;
  /** The end of an installed update can still have work. Until then it is not done, in milliseconds. */
  unfinished_until?: () => number | null;
  /** Tells the owner about a failed update. It must not throw. */
  notify_failure?: (attempt: UpdateAttempt) => void;
  now?: () => number;
  record_now?: () => string;
}
export function staged_app_path(current_root: string, app_sha: string): string {
  return join(current_root, STAGED_APP_PREFIX + app_sha);
}
/** Credentials alone never let a source checkout install an update. */
export async function installed_update_root(
  app_sha: string | null,
  app_root: string,
  database: string,
  own_service_unit: string | null,
): Promise<string | null> {
  if (!app_sha || !own_service_unit) return null;
  const [canonical_database, canonical_app] = await Promise.all([
    resolved_path(database),
    resolved_path(app_root),
  ]);
  const current_root = dirname(dirname(canonical_database));
  return canonical_app === selected_release(current_root) ? current_root : null;
}
export function validate_release(release: PublishedUpdate): void {
  if (release.manifest.runtime_contract === null)
    throw new UpdateConflict('This publication lacks a runtime contract. Republish the app.');
  if (release.expires_at === null) {
    if (release.artifact_source !== 'github-release')
      throw new UpdateConflict('Only GitHub Releases can have no expiry.');
    return;
  }
  let expired = false;
  try {
    const expiry = instant(release.expires_at);
    expired = expiry.epochMicroseconds <= BigInt(Date.now()) * 1000n;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'update timestamp requires a time zone')
      throw error;
    expired = true;
  }
  if (expired)
    throw new UpdateConflict('The pinned publication expired. Select a retained publication.');
}
function database_file_bytes(path: string): number {
  let total = 0;
  for (const file of [path, path + '-wal'])
    total += statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  return total;
}
function signature(path: string): string | null {
  try {
    const entry = lstatSync(path, { bigint: true });
    return [entry.dev, entry.ino, entry.size, entry.mtimeNs].join(':');
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR'].includes(String(error.code))
    )
      return null;
    return '-1';
  }
}
export class UpdateService {
  readonly programs?: AgentProgramUpdates;
  readonly sign_ins: LostSignIns;
  readonly attempts: FileUpdateAttemptStore;
  readonly current_app_sha: string | null;
  private readonly options: UpdateServiceOptions;
  private readonly now: () => number;
  private readonly record_now: () => string;
  private ready: PublishedUpdate | null = null;
  private last_checked = 0;
  /** When the first of the failed checks in a row ended. A good check clears it. */
  private failing_since: number | null = null;
  /** Why the newest release is refused, in words for the person. */
  private refused_release: string | null = null;
  private discovery: 'not_checked' | 'check_unavailable' | 'up_to_date' = 'not_checked';
  private last_state: string | null = null;
  private running = false;
  private incarnation = 0;
  private prefetching: Promise<void> | null = null;
  private snapshot_reader?: ReturnType<typeof holdDatabaseSnapshot>;
  private snapshot: Promise<string | null> = Promise.resolve(null);
  private advancing: Promise<void> | null = null;
  private readonly work = new Set<Promise<void>>();
  private stop_downloads = new AbortController();
  private getting_programs: Promise<void> | null = null;
  /** In a row. A later check tries again at `next_programs_at`, and a press at once. */
  private failed_programs = 0;
  private next_programs_at = 0;
  private stopping: Promise<void> | undefined;
  private shutdown_settlement: Promise<void> | undefined;
  private observer: NodeJS.Timeout | null = null;
  private preparation_attempt_id: string | null = null;
  private closed_reason: string | null = null;
  private installer_starting: { attempt_id: string; until: number } | null = null;
  constructor(options: UpdateServiceOptions) {
    this.options = options;
    if (options.backends?.machine_backends)
      this.programs = new AgentProgramUpdates(options.attempts, options.backends);
    this.attempts = options.attempts;
    this.sign_ins = new LostSignIns(
      options.attempts,
      options.runtime.database,
      (key) => options.backends?.driver_of(key)?.client.label ?? key,
    );
    this.current_app_sha = options.current_app_sha;
    this.now = options.now ?? (() => Date.now() / 1000);
    this.record_now = options.record_now ?? utc_now;
  }
  owns_preparation(attempt_id: string): boolean {
    return (
      (this.preparation_attempt_id === attempt_id && this.advancing !== null) ||
      (this.installer_starting?.attempt_id === attempt_id &&
        this.now() < this.installer_starting.until)
    );
  }
  /** Ends the wait early if the installer claimed the update or can no longer come. */
  async observe_installer(attempt_id: string): Promise<void> {
    const waiting = this.installer_starting;
    if (waiting?.attempt_id !== attempt_id) return;
    const over =
      this.attempts.read()?.steps.installer_started !== undefined ||
      (await this.options.installer.has_ended(attempt_id).catch((error: unknown) => {
        console.warn('The job of the installer could not be read; the home waits for it', error);
        return false;
      }));
    if (over && this.installer_starting === waiting) this.installer_starting = null;
  }
  /** The caller holds the installer lock. Returns the reopened generation, or null. */
  async recover_orphaned_attempt(attempt_id: string, generation: number): Promise<number | null> {
    const admission = this.options.write_admission;
    if (
      admission === undefined ||
      admission.generation !== generation ||
      this.owns_preparation(attempt_id)
    )
      return null;
    const facts = read_recovery_facts(dirname(this.options.database), this.options.current_root);
    const current = this.attempts.read();
    if ((current?.attempt_id ?? '') !== attempt_id) return null;
    const next = next_recovery_action(facts);
    let detail = RESTARTED_DETAIL;
    if (current?.state === 'installing') {
      // Another release answers here than the one that the home selects.
      if (facts.selected_sha !== this.current_app_sha) return null;
      detail =
        'The installer did not start in time, so nothing changed. Try again. If it fails again, restart the computer that Regular Staff runs on.';
    }
    switch (next.action) {
      case 'keep_closed':
        if (this.closed_reason !== next.reason)
          console.error(`Writes stay closed after an interrupted update: ${next.reason}`);
        this.closed_reason = next.reason;
        return null;
      case 'restore_previous':
        // This server owns the open database. Its next start restores before it opens SQLite.
        await this.restart_through_supervisor();
        return null;
      case 'check_previous':
        // Only a start that saw the recorded return is a trial, and only its trial opens writes.
        if (!next.return_recorded) {
          await this.restart_through_supervisor();
          return null;
        }
        if (admission.prepared_home_attempt !== attempt_id) return null;
        detail = 'The installer stopped. Regular Staff restored and checked the previous version.';
        break;
    }
    if (current !== null && !SETTLED_ATTEMPT_STATES.has(current.state))
      this.attempts.change(attempt_id, states(current.state), (record) => ({
        ...record,
        state: 'failed',
        detail,
      }));
    return admission.reopen_if_current(generation);
  }
  private async restart_through_supervisor(): Promise<void> {
    const socket = process.env.REGULAR_STAFF_SERVER_CONTROL_SOCKET;
    if (!socket) throw new Error('The interrupted update needs its home supervisor');
    assert_installer_path(socket);
    await request_control(socket, { version: 1, operation: 'restart' });
  }
  ready_release(): PublishedUpdate | null {
    if (this.ready === null || this.ready.manifest.app_sha === this.current_app_sha) return null;
    try {
      validate_release(this.ready);
    } catch (error) {
      if (error instanceof UpdateConflict) return null;
      throw error;
    }
    return this.ready;
  }
  ready_screens_root(): string | null {
    const release = this.ready_release();
    return release === null
      ? null
      : staged_app_path(this.options.current_root, release.manifest.app_sha);
  }
  refresh_available(options: { force?: boolean } = {}): void {
    if (!this.running || this.options.provider === null || this.prefetching !== null) return;
    const current = this.attempts.read();
    if (current !== null && !SETTLED_ATTEMPT_STATES.has(current.state)) return;
    const interval =
      this.options.provider.refresh_interval_seconds ?? UPDATE_AVAILABILITY_REFRESH_SECONDS;
    if (!options.force && this.now() - this.last_checked < interval) return;
    this.last_checked = this.now();
    // Reserve the flight before a provider or commit callback can re-enter this door.
    void this.prefetch().catch((error: unknown) => {
      console.warn('Update prefetch did not complete; it retries later', error);
    });
  }
  prefetch(): Promise<void> {
    if (!this.running) return Promise.resolve();
    if (this.prefetching !== null) return this.prefetching;
    const incarnation = this.incarnation;
    const flight = Promise.resolve()
      .then(() => this.prefetch_release(incarnation))
      .then(() => {
        this.failing_since = null;
      })
      .catch((error: unknown) => {
        this.failing_since ??= this.now();
        const may_pass =
          error instanceof UpdateProviderUnavailable &&
          this.now() - this.failing_since < UPDATE_CHECK_QUIET_SECONDS;
        if (this.active(incarnation) && !may_pass) {
          this.discovery = 'check_unavailable';
          this.refused_release =
            error instanceof UntrustedRelease
              ? `${error.message} No update installs until this is corrected.`
              : null;
          this.ready = null;
          this.prepare_snapshot(null);
          this.options.changes.emit();
        }
        throw error;
      })
      .finally(() => {
        if (this.prefetching === flight) this.prefetching = null;
        this.work.delete(flight);
      });
    this.prefetching = flight;
    this.work.add(flight);
    return flight;
  }
  private active(incarnation: number): boolean {
    return this.running && this.incarnation === incarnation;
  }
  private async prefetch_release(incarnation: number): Promise<void> {
    const provider = this.options.provider;
    if (!this.active(incarnation) || provider === null) return;
    const release = await provider.available();
    if (!this.active(incarnation)) return;
    const applied = this.attempts.read();
    // Earlier Darwin homes recorded the home archive but discarded its signed machine package.
    if (
      applied?.state === 'done' &&
      applied.to_sha === this.current_app_sha &&
      applied.release.manifest.runtime_contract?.system === 'darwin' &&
      applied.release.mac === null &&
      applied.release.parts?.machines['darwin-arm64']
    ) {
      const saved = applied.release;
      const published =
        release?.proof_artifact_id === saved.proof_artifact_id
          ? release
          : await provider.available(saved.proof_artifact_id);
      if (!this.active(incarnation)) return;
      if (
        published?.mac &&
        published.proof_artifact_id === saved.proof_artifact_id &&
        published.publication_run_id === saved.publication_run_id &&
        published.manifest.app_sha === applied.to_sha &&
        published.archive_sha256 === saved.archive_sha256 &&
        published.mac.archive_sha256 === saved.parts!.machines['darwin-arm64']!.archive_sha256 &&
        this.attempts.read()?.attempt_id === applied.attempt_id
      ) {
        const repaired = this.attempts.change(applied.attempt_id, states('done'), (current) => ({
          ...current,
          mac_attempt_id: current.mac_attempt_id ?? current.attempt_id,
          release: { ...current.release, mac: published.mac },
        }));
        await this.options.machine_updates.prepare(repaired.release);
        if (!this.active(incarnation)) return;
      }
    }
    if (release === null || release.manifest.app_sha === this.current_app_sha) {
      this.ready = null;
      this.prepare_snapshot(null);
      this.discovery = 'up_to_date';
      this.options.changes.emit();
      return;
    }
    validate_release(release);
    if (JSON.stringify(release) === JSON.stringify(this.ready)) {
      if (this.now() >= this.next_programs_at) this.get_memory_programs(release);
      return;
    }
    // A press during the check needs the files that staging deletes.
    const pressed = this.attempts.read();
    if (pressed !== null && !SETTLED_ATTEMPT_STATES.has(pressed.state)) return;
    // Staging deletes the files of the release that waits, also when the new download then fails.
    if (this.ready !== null) {
      this.ready = null;
      this.prepare_snapshot(null);
      this.options.changes.emit();
    }
    const staged = await this.options.staging.stage(provider, release, this.options.current_root);
    if (!this.active(incarnation)) return;
    const steps = await this.options.installer.node_schema_steps_pending(
      this.options.database,
      staged,
    );
    if (!this.active(incarnation)) return;
    this.discovery = 'up_to_date';
    this.ready = release;
    this.prepare_snapshot(this.database_change(steps) ? release : null);
    this.options.changes.emit();
    try {
      await this.options.machine_updates.prepare(release);
    } catch (error) {
      if (this.active(incarnation))
        console.warn('Machine archive preparation did not complete', error);
    }
    if (this.active(incarnation)) this.get_memory_programs(release);
  }
  /** In the background, because it can take longer than the time between two checks. */
  private get_memory_programs(release: PublishedUpdate): void {
    if (this.getting_programs !== null) return;
    const { signal } = this.stop_downloads;
    const staged = staged_app_path(this.options.current_root, release.manifest.app_sha);
    const flight = memory_backup(this.options.database)
      .get_programs_of_update(staged, signal)
      .then(
        () => {
          this.failed_programs = this.next_programs_at = 0;
        },
        (error: unknown) => {
          if (signal.aborted) return;
          const wait = MEMORY_PROGRAMS_FIRST_WAIT_SECONDS * 2 ** this.failed_programs++;
          // After a wrong checksum only a person tries again.
          this.next_programs_at =
            error instanceof ProgramsAreDamaged
              ? Infinity
              : this.now() + Math.min(wait, MEMORY_PROGRAMS_LONGEST_WAIT_SECONDS);
          console.warn('The programs of the memory for the update did not come', error);
        },
      )
      .finally(() => {
        if (this.getting_programs === flight) this.getting_programs = null;
        this.work.delete(flight);
      });
    this.getting_programs = flight;
    this.work.add(flight);
  }
  /** Refuses before anything is closed, so that no download holds up the messages of a person. */
  private require_memory_programs(release: PublishedUpdate): void {
    const staged = staged_app_path(this.options.current_root, release.manifest.app_sha);
    let is_missing: boolean;
    try {
      is_missing = memory_backup(this.options.database).misses_programs_of_update(staged);
    } catch (cause) {
      throw new UpdateConflict(
        'Regular Staff could not read if the memory is on, so nothing changed. Try again.',
        { cause },
      );
    }
    if (!is_missing) return;
    let last_try = '';
    if (this.failed_programs > 0 && this.getting_programs === null)
      last_try =
        this.next_programs_at === Infinity
          ? 'The last file was damaged, so Regular Staff deleted it and downloads it again. '
          : 'The last try failed. Check the internet connection and the free disk space of the home machine. ';
    this.get_memory_programs(release);
    throw new UpdateConflict(
      `Regular Staff is still downloading the programs that the memory needs for this update, so nothing changed. ${last_try}Update again in a few minutes.`,
    );
  }
  private database_change(pending_steps: boolean): boolean {
    // Older homes enroll their missing local machine on the candidate's first start, which stores
    // a credential even without a schema revision change.
    return pending_steps || !this.options.runtime.database.read(has_home_credential);
  }
  /**
   * Serialize snapshot replacement, shutdown and the press with the actual child completion, and
   * never touch an installer's copy.
   */
  private prepare_snapshot(release: PublishedUpdate | null): void {
    if (release && this.advancing) return;
    const { database, backup_directory, installer } = this.options;
    const task = this.snapshot
      .then(async (previous) => {
        if (previous) await rm(previous, { recursive: true, force: true });
        if (!release || !this.running || this.ready !== release) return null;
        const admission = this.options.write_admission;
        if (admission?.writes_admitted === false || this.advancing) return null;
        const attempt = this.attempts.read();
        if (
          attempt &&
          (!SETTLED_ATTEMPT_STATES.has(attempt.state) ||
            (admission?.path && admission.installer_active(attempt.attempt_id)))
        )
          return null;
        await remove_staged_copies(backup_directory);
        await require_snapshot_space(database, backup_directory);
        return installer.stage_snapshot(database, backup_directory);
      })
      .catch((error: unknown) => {
        // The press still requires a usable copy.
        console.warn('Could not prepare an advance update snapshot', error);
        return null;
      });
    this.snapshot = task;
    const flight = task.then(() => {
      this.work.delete(flight);
    });
    this.work.add(flight);
  }
  status(): UpdateStatus {
    this.refresh_available();
    let attempt = this.attempts.read();
    const until = this.options.unfinished_until?.() ?? null;
    if (attempt?.state === 'done' && until !== null)
      attempt = { ...attempt, state: 'installing', deadline_at: timestamp(until / 1000) };
    const available = this.ready_release();
    const machines = this.options.machine_updates.machine_states();
    const available_machines =
      available === null ? [] : this.options.machine_updates.machine_states(available);
    const interruption =
      available === null
        ? { stops_agents: false, agents: [], machine_ids: [] }
        : this.interruption(available_machines);
    const [state, allowed_actions, resolved_detail, deadline_at] = resolve(attempt, available);
    let detail = resolved_detail;
    const refused = this.discovery === 'check_unavailable' ? this.refused_release : null;
    if (refused !== null && available === null && (state === 'up_to_date' || state === 'failed'))
      detail = detail === null ? refused : `${detail} ${refused}`;
    const interrupted = state === 'available' ? interruption.agents : [];
    if (interrupted.length)
      detail = `The update interrupts this work, and Regular Staff resumes it afterwards: ${interrupted.join(', ')}.`;
    return {
      writes_admitted: this.options.write_admission?.writes_admitted ?? true,
      write_pause_reason: this.options.write_admission?.reason ?? null,
      machines: this.shown(machines),
      available_machines: this.shown(available_machines),
      interruption,
      state: state === 'up_to_date' ? this.discovery : state,
      allowed_actions,
      available,
      attempt,
      app_sha: this.current_app_sha,
      detail,
      deadline_at,
    };
  }
  release_page_seen(attempt_id: string): void {
    this.attempts.change(attempt_id, states('done'), (current) => ({
      ...current,
      extra: { ...current.extra, [RELEASE_PAGE_SEEN]: true },
    }));
  }
  /** A cloud computer updates when it wakes. A person sees it only when that failed. */
  private shown(machines: readonly MachineUpdateState[]): MachineUpdateState[] {
    return this.options.runtime.database.read((sql) =>
      machines.filter(
        ({ machine_id, state }) => state === 'failed' || !is_cloud_computer(sql, machine_id),
      ),
    );
  }
  private interruption(machines: readonly MachineUpdateState[]): UpdateInterruption {
    // Machine restarts interrupt turns. The home resumes them after the restart.
    const machine_ids = [
      ...new Set([
        this.options.runtime.database.read(home_machine_id),
        ...machines.filter((machine) => machine.changed).map((machine) => machine.machine_id),
      ]),
    ];
    const agents = this.options.runtime.conversation()?.update_interrupted_work(machine_ids) ?? [];
    return { stops_agents: agents.length > 0, agents, machine_ids };
  }
  private release_snapshot_reader(): void {
    this.snapshot_reader?.close();
    this.snapshot_reader = undefined;
  }
  private release_update_pause(): void {
    const admission = this.options.write_admission;
    const generation = admission?.reopen('update') ?? null;
    if (generation !== null) admission!.remove(generation);
  }
  private owns_attempt(attempt_id: string, state: UpdateAttemptState): boolean {
    const current = this.attempts.read();
    return current?.attempt_id === attempt_id && current.state === state;
  }
  private deadline(seconds: number): string {
    return timestamp(this.now() + seconds);
  }
  /**
   * A press always starts the update. Running work is never asked. The press is the owner's one
   * confirmation for the server, the selected machines and each Mac app. `client` only names the
   * device that pressed. A repeated press returns the pending attempt with its first client.
   */
  install(app_sha: string, client: ClientIdentity | null = null): UpdateAttempt {
    this.require_running();
    const pending = this.attempts.read();
    if (pending?.to_sha === app_sha && states('preparing', 'installing').has(pending.state))
      return pending;
    if (pending?.steps.rollback_failed !== undefined && this.options.write_admission?.writes_closed)
      throw new UpdateConflict(
        'Finish recovering the interrupted installation before starting another update.',
      );
    const release = this.ready_release();
    if (release === null || release.manifest.app_sha !== app_sha)
      throw new UpdateConflict('This update is no longer ready. Refresh and try again.');
    // An update starts only from open writes, so it alone holds the pause it closes.
    if (this.options.write_admission?.writes_admitted === false)
      throw new UpdateConflict('Writes are paused. Try again when Regular Staff is open.');
    this.options.runtime.assert_database_owned();
    this.require_memory_programs(release);
    const now = this.record_now();
    const machines = this.options.machine_updates.machine_states(release);
    // Writes can reopen before the installer finishes snapshot retention.
    // Keep its journal intact, even if this release needs no snapshot.
    const admission = this.options.write_admission;
    if (pending && admission?.path && admission.installer_active(pending.attempt_id))
      throw new UpdateConflict('The previous installer is still active. Try again in a minute.');
    const attempt = this.attempts.create({
      attempt_id: randomUUID().replaceAll('-', ''),
      from_sha: this.current_app_sha ?? '',
      to_sha: app_sha,
      state: 'preparing',
      created_at: now,
      updated_at: now,
      release,
      detail: null,
      deadline_at: this.deadline(
        press_deadline_seconds(database_file_bytes(this.options.database)),
      ),
      backup: null,
      snapshot_required: false,
      steps: { pressed: now },
      mac_attempt_id:
        release.mac === null && release.linux_executor == null
          ? null
          : randomUUID().replaceAll('-', ''),
      extra: {
        agent_programs: program_targets(machines),
        interruption: this.interruption(machines),
        confirmation: {
          client: client && {
            kind: client.kind,
            device_id: client.device_id,
            version: client.version,
          },
          mac: true,
          expires_at: this.deadline(UPDATE_CONFIRMATION_SECONDS),
          machines: machines
            .filter((machine) => machine.changed && machine.state !== 'unavailable')
            .map(({ machine_id, target_build_id }) => ({ machine_id, target_build_id })),
          minimum_bridge_version:
            release.compatibility?.desktop_shell.minimum_bridge_version ?? null,
        } satisfies UpdateConfirmation,
      },
    });
    this.launch();
    return attempt;
  }
  retry(attempt_id: string, client: ClientIdentity | null = null): UpdateAttempt {
    this.require_running();
    const attempt = this.attempts.read();
    if (attempt === null || attempt.attempt_id !== attempt_id || attempt.state !== 'failed')
      throw new UpdateConflict('The update changed or already moved on.');
    return this.install(attempt.to_sha, client);
  }
  retry_machine(
    machine_id: string,
    attempt_id: string,
  ): { attempt: UpdateAttempt; machine: MachineUpdateState } {
    this.require_running();
    this.options.runtime.assert_database_owned();
    this.options.machine_updates.retry_machine(machine_id, attempt_id);
    const attempt = this.attempts.read();
    const machine = this.options.machine_updates
      .machine_states()
      .find((value) => value.machine_id === machine_id);
    if (attempt === null || machine === undefined)
      throw new UpdateConflict('The machine update changed or already moved on.');
    return { attempt, machine };
  }
  start(): void {
    if (this.running) return;
    this.stopping = this.shutdown_settlement = undefined;
    this.stop_downloads = new AbortController();
    this.options.runtime.assert_database_owned();
    this.running = true;
    const attempt = this.attempts.read();
    if (attempt?.state === 'preparing')
      this.fail(attempt.attempt_id, states('preparing'), RESTARTED_DETAIL);
    this.report_failure();
    let previous = signature(this.attempts.path);
    let next_program_check = 0;
    this.observer = setInterval(() => {
      if (!this.running) return;
      const current = signature(this.attempts.path);
      if (current !== previous) {
        previous = current;
        next_program_check = 0;
        this.sign_ins.save();
        this.report_failure();
        this.options.changes.emit();
      }
      if (
        !this.programs ||
        this.now() < next_program_check ||
        this.options.unfinished_until?.() != null ||
        this.options.write_admission?.writes_admitted === false
      )
        return;
      next_program_check = this.now() + PROGRAM_CHECK_SECONDS;
      try {
        const pending = this.programs.advance(
          this.attempts.read(),
          this.current_app_sha,
          () => this.options.machine_updates.machine_states(),
          this.stop_downloads.signal,
          (task) => {
            this.work.add(task);
            void task.finally(() => this.work.delete(task));
          },
        );
        if (!pending) next_program_check = Infinity;
      } catch {
        console.warn('Could not check agent program updates.');
      }
    }, ATTEMPT_OBSERVER_SECONDS * 1000);
    this.observer.unref();
  }
  settled(): Promise<void> {
    return this.shutdown_settlement ?? Promise.allSettled([...this.work]).then(() => {});
  }
  stop(options: StopOptions): Promise<void> {
    if (this.stopping) return this.stopping;
    const deadline = options.deadline;
    this.running = false;
    this.stop_downloads.abort(new Error('Regular Staff stops'));
    this.incarnation++;
    if (this.observer !== null) clearInterval(this.observer);
    this.observer = null;
    this.release_snapshot_reader();
    this.prepare_snapshot(null);
    this.shutdown_settlement = Promise.allSettled([...this.work]).then(() => {});
    this.prefetching = this.advancing = this.getting_programs = null;
    this.stopping = observe_shutdown(
      this.shutdown_settlement,
      { deadline },
      'Shutdown deadline expired; ownership retained: updates',
      ['updates'],
    );
    return this.stopping;
  }
  poll(): boolean {
    if (!this.running) return false;
    const status = this.status();
    if (status.state !== this.last_state) {
      this.last_state = status.state;
      this.options.changes.emit();
    }
    const attempt = this.attempts.read();
    return attempt !== null && states('preparing', 'installing').has(attempt.state);
  }
  private launch(): void {
    const incarnation = this.incarnation;
    const flight = Promise.resolve()
      .then(() => this.launch_installer(incarnation))
      .catch((error: unknown) => console.error('Update launch did not complete', error))
      .finally(() => {
        const admission = this.options.write_admission;
        if (this.active(incarnation) && admission?.state === 'sends_closed')
          admission.reopen('update');
        if (this.advancing === flight) this.advancing = null;
        this.work.delete(flight);
      });
    this.advancing = flight;
    this.work.add(flight);
  }
  private async launch_installer(incarnation: number): Promise<void> {
    if (!this.active(incarnation)) return;
    const attempt = this.attempts.read();
    if (attempt?.state !== 'preparing') return;
    const attempt_id = (this.preparation_attempt_id = attempt.attempt_id);
    const conversation = this.options.runtime.conversation();
    let writes_closed = false;
    let staged_snapshot: string | null = null,
      staged_copy_seconds: number | null = null;
    try {
      this.options.runtime.assert_database_owned();
      try {
        this.options.runtime.database.write((tx) => {
          build_worker_runtime_definitions(
            read_definitions(tx),
            new Set(
              tx
                .all<{ skill_name: string }>(
                  'SELECT skill_name FROM managed_skills ORDER BY skill_name',
                )
                .map((row) => row.skill_name),
            ),
          );
          audit_ticket_registry_integrity(tx);
        });
      } catch (error) {
        const broken =
          error instanceof TicketIntegrityAuditFailure
            ? this.options.runtime.database.read((sql) =>
                sql.get<{ title: string }>('SELECT title FROM tickets WHERE id=?', [
                  error.ticket_id,
                ]),
              )
            : undefined;
        this.fail(
          attempt_id,
          states('preparing'),
          broken
            ? `The saved record of the Ticket '${broken.title}' is invalid, so Regular Staff refused the update and nothing changed. Repair that Ticket, then try again.`
            : 'A saved Ticket or Worker type failed its check, so Regular Staff refused the update and nothing changed. The server log names it. Repair it, then try again.',
          error,
        );
        return;
      }
      const staged = staged_app_path(this.options.current_root, attempt.to_sha);
      if (!statSync(staged, { throwIfNoEntry: false })?.isDirectory())
        throw new Error('the staged release is missing');
      await this.options.machine_updates.prepare_home?.(attempt.release);
      if (!this.active(incarnation)) return;
      const database_bytes = database_file_bytes(this.options.database);
      const steps_pending = await this.options.installer.node_schema_steps_pending(
        this.options.database,
        staged,
      );
      if (!this.active(incarnation)) return;
      const beside = memory_backup(this.options.database).copied_by_update(staged);
      const memory_fits = await memory_copy_fits(this.options.database, beside);
      if (!this.active(incarnation)) return;
      if (!memory_fits) {
        this.fail(
          attempt_id,
          states('preparing'),
          'The disk has no room for the copy of the memory that this update makes first, so nothing changed. Free some space, then try again.',
        );
        return;
      }
      try {
        await memory_backup(this.options.database).check_programs_of_update(staged);
      } catch (error) {
        if (!this.active(incarnation)) return;
        this.fail(
          attempt_id,
          states('preparing'),
          'The programs that the memory needs for this update are absent or damaged, so nothing changed. Try again to download them.',
          error,
        );
        return;
      }
      if (!this.active(incarnation)) return;
      const snapshot_required = this.database_change(steps_pending);
      // Take the staged snapshot before awaiting, because a superseding offer removes it.
      const started = performance.now();
      if (snapshot_required) {
        const prepared = this.snapshot;
        this.snapshot = Promise.resolve(null);
        staged_snapshot = await prepared;
      } else this.prepare_snapshot(null);
      if (!this.active(incarnation) || !this.owns_attempt(attempt_id, 'preparing')) return;
      if (snapshot_required) this.snapshot_reader = holdDatabaseSnapshot(this.options.database);
      if (
        staged_snapshot &&
        (this.ready?.archive_sha256 !== attempt.release.archive_sha256 ||
          !(await is_staged_copy(staged_snapshot, this.options.backup_directory)) ||
          !(await stage_matches(this.options.database, join(staged_snapshot, 'database.sqlite'))))
      ) {
        await rm(staged_snapshot, { recursive: true, force: true });
        staged_snapshot = null;
      }
      if (snapshot_required) {
        if (!staged_snapshot) await remove_staged_copies(this.options.backup_directory);
        try {
          try {
            await require_snapshot_space(this.options.database, this.options.backup_directory, {
              beside,
              staged: staged_snapshot !== null,
            });
          } catch (error) {
            if (!(error instanceof SnapshotSpaceShortage) || !staged_snapshot) throw error;
            await rm(staged_snapshot, { recursive: true, force: true });
            staged_snapshot = null;
            await require_snapshot_space(this.options.database, this.options.backup_directory, {
              beside,
            });
          }
        } catch (error) {
          if (!this.active(incarnation)) return;
          this.fail(
            attempt_id,
            states('preparing'),
            error instanceof SnapshotSpaceShortage
              ? error.message
              : 'Regular Staff could not measure the space for the database snapshot, so nothing changed. The server log has the details.',
            error,
          );
          return;
        }
        if (!this.active(incarnation) || !this.owns_attempt(attempt_id, 'preparing')) return;
        try {
          staged_snapshot ??= await this.options.installer.stage_snapshot(
            this.options.database,
            this.options.backup_directory,
          );
        } catch (error) {
          if (!this.active(incarnation)) return;
          this.fail(
            attempt_id,
            states('preparing'),
            'The rollback copy could not be prepared. Nothing changed. Check free disk space and press Update again.',
            error,
          );
          return;
        }
        staged_copy_seconds = (performance.now() - started) / 1000;
      }
      if (!this.active(incarnation) || !this.owns_attempt(attempt_id, 'preparing')) return;
      // The reader preserves sends during the copy. Stop new sends before checking for pending ones.
      this.options.write_admission?.close('update', 'sends_closed');
      // Startup records any undelivered owner messages when the installer restarts the home.
      const send_deadline = AbortSignal.timeout(UPDATE_SEND_DRAIN_SECONDS * 1000);
      while (!send_deadline.aborted && conversation?.has_pending_update_sends()) {
        await delay(ATTEMPT_OBSERVER_SECONDS * 1000);
        if (!this.active(incarnation) || !this.owns_attempt(attempt_id, 'preparing')) return;
      }
      const command = this.options.installer.prepare({
        current_root: this.options.current_root,
        database: this.options.database,
        data_directory: dirname(this.options.database),
        backup_directory: this.options.backup_directory,
        attempt_id,
        service_unit: this.options.service_unit,
        health_url: this.options.health_url,
        health_timeout_seconds: UPDATE_HEALTH_TIMEOUT_SECONDS,
      });
      if (!this.active(incarnation) || !this.owns_attempt(attempt_id, 'preparing')) return;
      // Close writes only after everything that can refuse has run; the trial app starts behind
      // this marker, which the installer removes.
      const admission = this.options.write_admission;
      if (admission !== undefined) {
        writes_closed = true;
        admission.freeze(attempt_id);
      }
      this.attempts.change(attempt_id, states('preparing'), (current) => ({
        ...current,
        state: 'installing',
        detail: null,
        snapshot_required,
        staged_snapshot,
        extra:
          staged_copy_seconds === null
            ? current.extra
            : { ...current.extra, snapshot_seconds: { staged_copy: staged_copy_seconds } },
        deadline_at: this.deadline(
          install_deadline_seconds({
            backup: snapshot_required,
            steps: steps_pending,
            database_bytes,
          }),
        ),
        steps: { ...current.steps, installing: this.record_now() },
      }));
      await this.options.installer.launch(attempt_id, command);
      this.installer_starting = { attempt_id, until: this.now() + INSTALLER_START_SECONDS };
    } catch (error) {
      if (
        !this.owns_attempt(attempt_id, 'installing') &&
        !this.owns_attempt(attempt_id, 'preparing')
      )
        return;
      const fail_before_start = () => {
        if (this.attempts.read()?.steps.installer_started !== undefined) return;
        console.error('Update did not start its installer', error);
        this.fail(
          attempt_id,
          states('preparing', 'installing'),
          'The update could not start, so nothing changed. The server log has the details.',
        );
        if (writes_closed) this.release_update_pause();
      };
      // The OS can start the unit before its client disconnects or times out, so the last check
      // must serialize with the installer's claim.
      if (writes_closed)
        await with_installer_lock(dirname(this.options.database), attempt_id, async () =>
          fail_before_start(),
        );
      else fail_before_start();
    } finally {
      if (!this.owns_attempt(attempt_id, 'installing')) this.release_snapshot_reader();
      if (staged_snapshot !== null) {
        const copy = staged_snapshot;
        await Promise.resolve()
          .then(() =>
            this.attempts.read()?.state === 'installing'
              ? undefined
              : rm(copy, { recursive: true, force: true }),
          )
          .catch((error: unknown) =>
            console.error('The staged update snapshot could not be removed', error),
          );
      }
    }
  }
  private report_failure(): void {
    try {
      const attempt = this.attempts.read();
      if (attempt?.state === 'failed') this.release_snapshot_reader();
      if (attempt?.state !== 'failed' || attempt.steps.failure_reported !== undefined) return;
      this.attempts.change(attempt.attempt_id, states('failed'), (current) => ({
        ...current,
        steps: { ...current.steps, failure_reported: this.record_now() },
      }));
      console.error(
        `Update to ${attempt.to_sha} failed: ${attempt.detail ?? 'no reason was recorded'}`,
      );
      this.options.notify_failure?.(attempt);
    } catch (error) {
      if (!(error instanceof UpdateConflict))
        console.error('The update failure could not be reported', error);
    }
  }
  /** The detail is the owner's plain sentence. A raw error goes only to the server log. */
  private fail(
    attempt_id: string,
    expected: ReadonlySet<UpdateAttemptState>,
    detail: string,
    cause?: unknown,
  ): void {
    if (cause !== undefined) console.error(detail, cause);
    this.options.runtime.assert_database_owned();
    try {
      this.attempts.change(attempt_id, expected, (current) => ({
        ...current,
        state: 'failed',
        detail,
      }));
    } catch (error) {
      if (!(error instanceof UpdateConflict)) throw error;
    }
    if (this.running) this.report_failure();
  }
  private require_running(): void {
    if (!this.running)
      throw new UpdateConflict('Regular Staff is shutting down. Retry after it restarts.');
    const refusal = this.options.install_refusal?.() ?? null;
    if (refusal !== null) throw new UpdateConflict(refusal);
  }
}
