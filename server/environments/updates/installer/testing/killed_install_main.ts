/**
 * Test-only installer process. It runs the real install() with scripted service and health
 * effects up to one point, says so in `<root>/stopped`, and blocks there until the parent
 * SIGKILLs it. No handler, catch or finally runs after that point.
 */
import '../../../../core/take_settings.ts';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import BetterSqlite3 from 'better-sqlite3';
import { applySchemaSteps } from '../../../../core/database/index.ts';
import type { SchemaStep } from '../../../../core/database/schema_steps/contracts.ts';
import {
  BASELINE_SEED,
  probe_step,
  rebuild_step,
} from '../../../../core/database/schema_steps/testing/steps.ts';
import { unit_directory } from '../../../../installation/service_definition.ts';

export const KILLED_FROM = 'a'.repeat(40),
  KILLED_TO = 'b'.repeat(40),
  KILLED_ATTEMPT = 'killed-install';
export const KILLED_HEAD = rebuild_step.revision;
export const KILLED_SERVICE = 'panels-live.service';
/** The unit that the VPS home had before updates corrected it. */
export const VPS_UNIT = fs.readFileSync(new URL('./vps_home.service', import.meta.url), 'utf8');
export const installed_unit = (root: string) =>
  join(unit_directory(join(root, 'account')), KILLED_SERVICE);
/** The same unit in the home folder `root`. */
export const unit_of = (root: string) => VPS_UNIT.replaceAll('%h/Deployments/Panels/current', root);
/** The one file of the memory that a backup holds. */
export function write_memory(data: string, note: string): void {
  fs.mkdirSync(join(data, 'memory/copy'), { recursive: true });
  fs.writeFileSync(join(data, 'memory/copy/note.md'), note);
}

/**
 * `before:<step>` stops after the work of a step and before the record names it.
 * `after:<step>` stops once the record names it. The other points have no step of their own.
 */
const UPDATE_POINTS = [
  'after:installer_started',
  'before:service_stopped',
  'after:service_stopped',
  'after:interruptions_captured',
  'before:backup',
  'after:backup',
  'before:selecting',
  'after:selecting',
  'before:app_swapped',
  'after:app_swapped',
  'first_step_open',
  'second_step_open',
  'service_file_written',
  'before:service_started',
  'after:service_started',
  'before:healthy',
  'after:healthy',
  'after:done',
] as const;
const RETURN_POINTS = [
  'after:rollback_service_stopped',
  'before:rollback_database_restored',
  'after:rollback_database_restored',
  'service_file_returned',
  'previous_selected',
  'before:rollback_app_restored',
  'after:rollback_app_restored',
  'after:rollback_service_started',
  'after:rollback_healthy',
  'after:failed',
] as const;
export const KILL_POINTS: readonly string[] = [...UPDATE_POINTS, ...RETURN_POINTS];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, point] = process.argv.slice(2) as [string, string];
  const data = join(root, 'data'),
    database = join(data, 'planner.db');
  const returns = (RETURN_POINTS as readonly string[]).includes(point);
  const stop_at = (reached: string): void => {
    if (reached !== point) return;
    fs.writeFileSync(join(root, 'stopped'), point);
    // Bounded, so an orphan of a dead test run still ends.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    throw new Error(`nobody killed the installer at ${point}`);
  };
  // The atomic rename of the record is the moment a step becomes durable.
  const rename = fs.renameSync;
  const steps_in = (path: string): string[] =>
    Object.keys(JSON.parse(fs.readFileSync(path, 'utf8')).steps);
  fs.renameSync = (from, to) => {
    const target = String(to);
    if (basename(target).startsWith('.app-next-')) stop_at('previous_selected');
    if (basename(target) === KILLED_SERVICE) {
      const returned = fs.readFileSync(from, 'utf8') === unit_of(root);
      rename(from, to);
      return stop_at(returned ? 'service_file_returned' : 'service_file_written');
    }
    if (basename(target) !== 'update-attempt.json') return rename(from, to);
    const known = steps_in(target);
    const added = steps_in(String(from)).filter((step) => !known.includes(step));
    for (const step of added) stop_at('before:' + step);
    rename(from, to);
    for (const step of added) stop_at('after:' + step);
  };
  syncBuiltinESMExports();
  const { install } = await import('../install.ts');
  const { correct_service_files } = await import('../service_files.ts');
  const { InstallationRecord } = await import('../record.ts');
  const { create_database_backup, stage_database_copy } =
    await import('../../../backup/capture.ts');
  const { restore_database_snapshot } = await import('../../../backup/restore.ts');
  const open = (step: SchemaStep, name: string): SchemaStep => ({
    ...step,
    apply(transaction) {
      step.apply(transaction);
      stop_at(name);
    },
  });
  const request = {
    current_root: root,
    database,
    data_directory: data,
    backup_directory: join(root, 'backups'),
    attempt_id: KILLED_ATTEMPT,
    node_executable: process.execPath,
    service_unit: KILLED_SERVICE,
    health_url: 'http://127.0.0.1:0',
    health_timeout_seconds: 1,
  };
  const attempt = join(data, 'update-attempt.json');
  const staged_snapshot = await stage_database_copy(database, request.backup_directory);
  fs.writeFileSync(
    attempt,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(attempt, 'utf8')), staged_snapshot }),
  );
  await install(
    request,
    {
      async service() {},
      async capture() {
        return { kind: 'returned', returncode: 0 };
      },
      async snapshot(deployed_revision, _lock, staged_copy) {
        // The snapshot can hold an older memory than the home, because the update prepares it.
        write_memory(data, 'older');
        const snapshot = await create_database_backup(
          database,
          request.backup_directory,
          deployed_revision,
          { staged_copy },
        );
        write_memory(data, 'live');
        new InstallationRecord(request).snapshot_taken(snapshot);
      },
      async schema_steps(_descriptor, backup_taken) {
        applySchemaSteps(
          database,
          [open(probe_step, 'first_step_open'), open(rebuild_step, 'second_step_open')],
          {
            head_revision: KILLED_HEAD,
            expected_statements: null,
            refuse_pending: !backup_taken,
            baseline: BASELINE_SEED,
          },
        );
      },
      async correct_services() {
        await correct_service_files({
          system: 'linux',
          account_home: join(root, 'account'),
          root,
          service_unit: KILLED_SERVICE,
          data_directory: data,
          attempt_id: KILLED_ATTEMPT,
          read_job: () => Promise.reject(new Error('systemd has no launchd jobs')),
        });
      },
      async verify_snapshot() {},
      async restore(snapshot) {
        await restore_database_snapshot(snapshot, database, {
          live_stopped: true,
          failed_update: true,
        });
      },
      async healthy(sha) {
        if (sha === KILLED_FROM) return true;
        // The new app writes during its trial. A return must not keep this row.
        const connection = new BetterSqlite3(database);
        connection.exec("INSERT INTO schema_step_probe VALUES ('trial', 'a')");
        connection.close();
        return !returns;
      },
    },
    { stderr() {} },
    new AbortController().signal,
  );
  throw new Error(`the installer in ${dirname(database)} passed ${point}`);
}
