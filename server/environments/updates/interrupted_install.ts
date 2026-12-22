/** Startup fallback when the detached installer died and the OS restarted the home first. */
import { dirname } from 'node:path';
import { restore_database_snapshot } from '../backup/restore.ts';
import { resolved_path } from '../paths.ts';
import { with_installer_lock } from '../write_admission.ts';
import { restore_served_folders } from './installer/folder_moves.ts';
import { InstallationRecord } from './installer/record.ts';
import { selected_release, selected_sha } from './installer/selection.ts';
import { next_recovery_action } from './logic/recovery.ts';
import type { RecoveryAction } from './logic/recovery.ts';
import { read_update_files, restore_previous_release } from './recovery.ts';

export interface InterruptedInstallInputs {
  readonly database: string;
  /** The app this process runs from. Recovery acts only when it is the installed `app`. */
  readonly app_root: string;
  readonly app_sha: string | null;
}
/** What only a start can do, before the database opens. The running service does the rest. */
function start_must_act(next: RecoveryAction): boolean {
  return (
    next.action === 'restore_previous' ||
    (next.action === 'check_previous' && !next.return_recorded) ||
    (next.action === 'keep_closed' && !next.app_may_start)
  );
}
/** Recovery never promotes a trial. A live installer retains its lock and decides. */
export async function recover_interrupted_install(
  inputs: InterruptedInstallInputs,
): Promise<'none' | 'rolled_back'> {
  const app_sha = inputs.app_sha;
  if (!app_sha) return 'none';
  const database = await resolved_path(inputs.database);
  const data_directory = dirname(database),
    current_root = dirname(data_directory);
  if ((await resolved_path(inputs.app_root)) !== selected_release(current_root)) return 'none';
  const decide = (): RecoveryAction =>
    next_recovery_action({
      ...read_update_files(data_directory),
      selected_sha: selected_sha(current_root) === app_sha ? app_sha : null,
    });
  if (!start_must_act(decide())) return 'none';
  const owned = await with_installer_lock(data_directory, null, async () => {
    const next = decide();
    if (next.action === 'keep_closed' && !next.app_may_start)
      throw new Error(`An interrupted update needs a manual repair: ${next.reason}`);
    if (next.action === 'check_previous' && !next.return_recorded)
      new InstallationRecord({ data_directory, attempt_id: next.attempt_id }).record(
        'rollback_app_restored',
      );
    if (next.action !== 'restore_previous') return 'none';
    // A schema step can commit before the trial starts. Only the installer's durable
    // result admits new work, so a new release without one is undone.
    await restore_previous_release(
      current_root,
      next,
      new InstallationRecord({ data_directory, attempt_id: next.attempt_id }),
      async (backup) => {
        restore_served_folders(database, next.attempt_id);
        await restore_database_snapshot(backup, database, { live_stopped: true });
      },
    );
    return 'rolled_back';
  });
  return owned.acquired ? owned.result : 'none';
}
