import { existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { holdDatabaseSnapshot } from '../../../core/database/index.ts';
import { join } from 'node:path';
import { is_staged_copy, stage_database_copy } from '../../backup/capture.ts';
import { stage_matches } from '../../backup/stopped_check.ts';
import { require_snapshot_space, SnapshotSpaceShortage } from './snapshot_space.ts';
import { is_object } from '../codec.ts';
import { release_update_marker, with_installer_lock } from '../../write_admission.ts';
import { forget_served_folder_moves } from './folder_moves.ts';
import { assert_installer_path, STAGED_APP_PREFIX } from './configuration.ts';
import { error_detail, InstallFailed } from './commands.ts';
import {
  installed_sha,
  release_path,
  select_release,
  selected_release,
  selected_sha,
} from './selection.ts';
import { next_recovery_action } from '../logic/recovery.ts';
import { read_recovery_facts, restore_previous_release } from '../recovery.ts';
import { InstallationRecord } from './record.ts';
import type { InstallerEffects, InstallerIO, InstallerRequest } from './contracts.ts';

function field(attempt: Record<string, unknown>, key: string): string {
  if (!Object.hasOwn(attempt, key)) throw new TypeError(`Update attempt is missing ${key}`);
  const value = attempt[key];
  if (typeof value !== 'string') throw new TypeError(`Update attempt ${key} must be a string`);
  return value;
}
function directory(path: string): boolean {
  assert_installer_path(path);
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(String(error.code))
    )
      return false;
    throw error;
  }
}
/** Refuse links and files before recursive directory removal. */
function rmtree(path: string, ignore_errors = false): void {
  assert_installer_path(path);
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink())
      throw new Error(`Cannot remove a symbolic link as a directory: ${path}`);
    if (!entry.isDirectory())
      throw Object.assign(new Error('Not a directory'), { code: 'ENOTDIR', path });
    rmSync(path, { recursive: true });
  } catch (error) {
    if (!ignore_errors) throw error;
  }
}
function move(source: string, destination: string, signal: AbortSignal): void {
  signal.throwIfAborted();
  assert_installer_path(source);
  assert_installer_path(destination);
  renameSync(source, destination);
}
function problem(error: unknown): string {
  if (error instanceof InstallFailed) return error.message;
  const detail = error_detail(error);
  return `${detail.name}: ${detail.message}`;
}
const incomplete_snapshot = 'The rollback copy could not be completed';

async function roll_back(
  request: InstallerRequest,
  effects: InstallerEffects,
  record: InstallationRecord,
  reason: string,
  resumed: boolean,
  signal: AbortSignal,
  lifetime_lock_fd: number,
): Promise<1> {
  signal.throwIfAborted();
  const next = next_recovery_action(
    read_recovery_facts(request.data_directory, request.current_root),
  );
  // The record keeps its last durable step, so the next reader refuses for the same reason.
  if (next.action !== 'restore_previous' && next.action !== 'check_previous')
    throw new InstallFailed(
      next.action === 'keep_closed'
        ? next.reason
        : 'The update record changed while its installer ran',
    );
  // This process stopped the service and selected nothing, so there is nothing to undo.
  const unchanged = !resumed && next.action === 'check_previous';
  const data_restored =
    next.action === 'restore_previous' ? next.backup !== null : next.data_restored;
  try {
    if (
      unchanged &&
      effects.recover_unchanged &&
      (await effects.recover_unchanged(next.from_sha))
    ) {
      record.record(
        'failed',
        'failed',
        `${reason}. The previous app kept running. Its auxiliary jobs were restored.`,
      );
      release_update_marker(request.data_directory, request.attempt_id);
      return 1;
    }
    if (!unchanged) {
      signal.throwIfAborted();
      await effects.service('stop');
      signal.throwIfAborted();
      record.record('rollback_service_stopped');
    }
    if (next.action === 'restore_previous')
      await restore_previous_release(
        request.current_root,
        next,
        record,
        (backup) => effects.restore(backup, lifetime_lock_fd),
        signal,
      );
    else record.record('rollback_app_restored');
    signal.throwIfAborted();
    await effects.service('start');
    signal.throwIfAborted();
    record.record('rollback_service_started');
    signal.throwIfAborted();
    const healthy = await effects.healthy(next.from_sha, request.attempt_id);
    signal.throwIfAborted();
    if (!healthy)
      throw new InstallFailed('the previous version did not pass its health check either');
  } catch (error) {
    signal.throwIfAborted();
    record.record(
      'rollback_failed',
      'failed',
      `${reason}. Regular Staff could not go back to the previous version: ${problem(error)}.`,
    );
    return 1;
  }
  record.record('rollback_healthy');
  let auxiliary_detail: string | null = null;
  try {
    auxiliary_detail = (await effects.finish_rollback?.()) ?? null;
  } catch (error) {
    auxiliary_detail = `Its auxiliary jobs did not restart: ${problem(error)}`;
  }
  if (auxiliary_detail) record.record('auxiliary_restart_failed', undefined, auxiliary_detail);
  const detail =
    unchanged && reason === incomplete_snapshot
      ? `${reason}. The previous version restarted. Nothing changed. Press Update again.`
      : `${reason}, so Regular Staff went back to ${data_restored ? 'the previous version and its data' : 'the previous version'}.`;
  record.record('failed', 'failed', auxiliary_detail ? detail + ' ' + auxiliary_detail : detail);
  release_update_marker(request.data_directory, request.attempt_id);
  return 1;
}
export async function install(
  request: InstallerRequest,
  effects: InstallerEffects,
  io: InstallerIO,
  signal: AbortSignal,
): Promise<0 | 1 | 2> {
  signal.throwIfAborted();
  assert_installer_path(request.current_root);
  assert_installer_path(request.database);
  assert_installer_path(request.data_directory);
  const owned = await with_installer_lock(
    request.data_directory,
    request.attempt_id,
    (descriptor) => install_locked(request, effects, io, signal, descriptor),
  );
  if (!owned.acquired) {
    io.stderr('Another installer still owns this update.\n');
    return 2;
  }
  return owned.result;
}
async function prepare_snapshot(request: InstallerRequest, staged: unknown) {
  const { database, backup_directory } = request;
  let copy = typeof staged === 'string' ? staged : undefined;
  if (copy && !(await is_staged_copy(copy, backup_directory)))
    throw new Error('Unexpected staged snapshot path');
  // Overlap the home's reader and keep the WAL alive through the last server close.
  const reader = holdDatabaseSnapshot(database);
  const current = (path: string) => stage_matches(database, join(path, 'database.sqlite'));
  try {
    if (!copy || !(await current(copy))) {
      if (copy && existsSync(copy)) rmtree(copy);
      await require_snapshot_space(database, backup_directory);
      copy = await stage_database_copy(database, backup_directory);
      if (!(await current(copy))) throw new Error('The replacement snapshot changed');
    }
    await require_snapshot_space(database, backup_directory, { staged: true });
    return { reader, copy };
  } catch (error) {
    reader.close();
    if (copy && existsSync(copy)) rmtree(copy, true);
    throw error;
  }
}

async function install_locked(
  request: InstallerRequest,
  effects: InstallerEffects,
  io: InstallerIO,
  signal: AbortSignal,
  lifetime_lock_fd: number,
): Promise<0 | 1 | 2> {
  signal.throwIfAborted();
  assert_installer_path(request.current_root);
  assert_installer_path(request.database);
  assert_installer_path(request.data_directory);
  const record = new InstallationRecord(request),
    attempt = record.claim();
  if (attempt === null) {
    const facts = read_recovery_facts(request.data_directory, request.current_root);
    // A power loss can separate the durable result from the unlink.
    if (next_recovery_action(facts).action === 'open_writes')
      release_update_marker(request.data_directory, request.attempt_id);
    io.stderr('This update attempt is not waiting to install; nothing was changed.\n');
    return 2;
  }
  const to_sha = field(attempt, 'to_sha'),
    from_sha = field(attempt, 'from_sha');
  const app = join(request.current_root, 'app'),
    staged = join(request.current_root, STAGED_APP_PREFIX + to_sha);
  if (is_object(attempt.steps) && Object.hasOwn(attempt.steps, 'installer_started')) {
    await effects.resume_interrupted?.();
    return roll_back(
      request,
      effects,
      record,
      'The installer restarted before it committed the update',
      true,
      signal,
      lifetime_lock_fd,
    );
  }
  if (!directory(staged)) {
    record.record(
      'failed',
      'failed',
      'The update could not start because the downloaded version is missing. The current version kept running.',
    );
    release_update_marker(request.data_directory, request.attempt_id);
    return 1;
  }
  if (selected_sha(request.current_root) !== from_sha || installed_sha(app) !== from_sha) {
    record.record(
      'failed',
      'failed',
      'The update could not start because the installed version is not the one it expected. The current version kept running.',
    );
    release_update_marker(request.data_directory, request.attempt_id);
    return 1;
  }
  try {
    await effects.validate_service?.();
  } catch (error) {
    signal.throwIfAborted();
    record.record('failed', 'failed', `Mac identity refused: ${problem(error)}`);
    release_update_marker(request.data_directory, request.attempt_id);
    return 1;
  }

  let snapshot: Awaited<ReturnType<typeof prepare_snapshot>> | undefined;
  if (attempt.snapshot_required === true) {
    try {
      snapshot = await prepare_snapshot(request, attempt.staged_snapshot);
    } catch (error) {
      signal.throwIfAborted();
      io.stderr('Update snapshot preparation failed: ' + problem(error) + '\n');
      record.record(
        'failed',
        'failed',
        error instanceof SnapshotSpaceShortage
          ? error.message
          : 'The rollback copy could not be prepared. Nothing changed. Check free disk space and press Update again.',
      );
      release_update_marker(request.data_directory, request.attempt_id);
      return 1;
    }
  }
  try {
    try {
      signal.throwIfAborted();
      await effects.service('stop');
      signal.throwIfAborted();
      snapshot?.reader.release();
      record.record('service_stopped');
      signal.throwIfAborted();
      const capture = await effects.capture();
      signal.throwIfAborted();
      if (capture.kind === 'unavailable')
        io.stderr(`Interruption capture unavailable: ${capture.detail}\n`);
      signal.throwIfAborted();
      record.record('interruptions_captured');
      if (snapshot) {
        try {
          await effects.snapshot(from_sha, lifetime_lock_fd, snapshot.copy);
        } catch (error) {
          if (existsSync(snapshot.copy)) rmtree(snapshot.copy, true);
          if (error instanceof InstallFailed) throw error;
          io.stderr('Update snapshot failed: ' + problem(error) + '\n');
          throw new InstallFailed(incomplete_snapshot);
        }
        signal.throwIfAborted();
        attempt.backup = record.read().backup;
        if (typeof attempt.backup !== 'string')
          throw new InstallFailed('The database snapshot was not recorded');
      }
    } finally {
      snapshot?.reader.close();
    }
    const target = release_path(request.current_root, to_sha);
    if (existsSync(target)) rmtree(target);
    move(staged, target, signal);
    record.record('selecting');
    select_release(request.current_root, to_sha);
    record.record('app_swapped');
    signal.throwIfAborted();
    await effects.schema_steps(lifetime_lock_fd, typeof attempt.backup === 'string');
    signal.throwIfAborted();
    await effects.correct_services?.();
    signal.throwIfAborted();
    await effects.service('start');
    signal.throwIfAborted();
    record.record('service_started');
    signal.throwIfAborted();
    const healthy = await effects.healthy(to_sha, request.attempt_id);
    signal.throwIfAborted();
    if (!healthy) throw new InstallFailed('The new version did not pass its health check');
  } catch (error) {
    signal.throwIfAborted();
    const reason =
      error instanceof InstallFailed
        ? error.message
        : `The new version could not be installed (${problem(error)})`;
    return roll_back(request, effects, record, reason, false, signal, lifetime_lock_fd);
  }
  record.record('healthy');
  let completion_detail: string | null = null;
  try {
    completion_detail = (await effects.finish_success?.()) ?? null;
  } catch (error) {
    completion_detail = `The release passed health, but its auxiliary jobs did not restart: ${problem(error)}`;
  }
  if (completion_detail) record.record('auxiliary_restart_failed', undefined, completion_detail);
  record.record('done', 'done', completion_detail);
  try {
    forget_served_folder_moves(request.database, request.attempt_id);
  } catch (error) {
    io.stderr(`Could not remove the completed folder journal: ${problem(error)}\n`);
  }
  release_update_marker(request.data_directory, request.attempt_id);
  assert_installer_path(request.current_root);
  for (const folder of readdirSync(request.current_root)) {
    const path = join(request.current_root, folder);
    if (
      /^\.release-[0-9a-f]{40}$/.test(folder) &&
      path !== release_path(request.current_root, from_sha) &&
      path !== selected_release(request.current_root)
    )
      rmtree(path, true);
  }
  if (attempt.snapshot_required === true && typeof attempt.backup === 'string')
    await retain_snapshot(effects, record, attempt.backup, from_sha, signal);
  return 0;
}
async function retain_snapshot(
  effects: InstallerEffects,
  record: InstallationRecord,
  snapshot: string,
  from_sha: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await effects.verify_snapshot(snapshot, from_sha);
  } catch (error) {
    signal.throwIfAborted();
    console.error(`Update snapshot retention did not finish: ${problem(error)}`);
    record.record('snapshot_late_work_failed');
  }
}
