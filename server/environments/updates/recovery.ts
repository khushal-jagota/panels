/** Reads what the recovery decision needs, and puts back the previous release when it says so. */
import { readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { attempt_path, missing, read_record_json } from './attempts.ts';
import { is_object, parse_attempt } from './codec.ts';
import { STAGED_APP_PREFIX } from './configuration.ts';
import { assert_installer_path } from './installer/configuration.ts';
import type { InstallationRecord } from './installer/record.ts';
import {
  installed_sha,
  release_path,
  select_release,
  selected_sha,
} from './installer/selection.ts';
import type { RecoveryAction, RecoveryFacts } from './logic/recovery.ts';
import { restore_service_files } from './installer/service_files.ts';

function read_record(data_directory: string): RecoveryFacts['record'] {
  try {
    const value = read_record_json(attempt_path(data_directory));
    return is_object(value) ? value : 'unreadable';
  } catch (error) {
    if (missing(error)) return null;
    if (error instanceof SyntaxError || error instanceof TypeError) return 'unreadable';
    throw error;
  }
}
function readable(record: RecoveryFacts['record']): boolean {
  if (record === null) return true;
  try {
    parse_attempt(record);
    return true;
  } catch {
    return false;
  }
}
function read_marker(data_directory: string): string | null {
  try {
    return readFileSync(join(data_directory, 'update-barrier.json'), 'utf8').trim();
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
/** The caller holds the installer lock, unless it only looks. */
export function read_recovery_facts(data_directory: string, current_root: string): RecoveryFacts {
  return { ...read_update_files(data_directory), selected_sha: selected_sha(current_root) };
}
/** For a running app, which knows its own release and needs no look at the link. */
export function read_update_files(
  data_directory: string,
): Pick<RecoveryFacts, 'record' | 'marker'> {
  assert_installer_path(data_directory);
  const record = read_record(data_directory),
    marker = read_marker(data_directory);
  // Behind a marker, the repair must save a result, and only a record that the home reads can
  // take one. Without a marker, damage in the record of an ended update stops nothing.
  return { record: marker !== null && !readable(record) ? 'unreadable' : record, marker };
}

/**
 * Data and service files before the app. A kill between them leaves the new app selected, so the next reader
 * repeats the whole return. The other order would start the previous app on newer data.
 */
export async function restore_previous_release(
  current_root: string,
  next: Extract<RecoveryAction, { action: 'restore_previous' }>,
  record: InstallationRecord,
  restore_data: (backup: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const previous = release_path(current_root, next.from_sha);
  assert_installer_path(previous);
  if (
    !statSync(previous, { throwIfNoEntry: false })?.isDirectory() ||
    installed_sha(previous) !== next.from_sha
  )
    throw new Error('Interrupted update cannot verify its retained previous release');
  if (next.backup !== null) {
    signal?.throwIfAborted();
    await restore_data(next.backup);
    signal?.throwIfAborted();
    record.record('rollback_database_restored');
  }
  restore_service_files(record.request.data_directory, next.attempt_id);
  signal?.throwIfAborted();
  select_release(current_root, next.from_sha);
  signal?.throwIfAborted();
  renameSync(
    release_path(current_root, next.to_sha),
    join(current_root, STAGED_APP_PREFIX + next.to_sha),
  );
  record.record('rollback_app_restored');
}
