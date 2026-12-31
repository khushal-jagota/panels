import '../../core/take_settings.ts';
import { create_database_backup } from '../backup/capture.ts';
import { assert_test_database_path } from '../../core/test_paths.ts';
import { expand_path } from '../paths.ts';
import { InstallationRecord } from './installer/record.ts';
const args = process.argv.slice(2);
if (args.length !== 6) {
  process.stderr.write(
    'expected database, backup directory, deployed revision, data directory, attempt and staged copy\n',
  );
  process.exitCode = 1;
} else {
  const [database, backup_directory, deployed_revision, data_directory, attempt_id, staged_copy] =
    args as [string, string, string, string, string, string];
  for (const path of [database, backup_directory, data_directory, staged_copy]) {
    assert_test_database_path(path);
    assert_test_database_path(expand_path(path));
  }
  const started = performance.now();
  const snapshot = await create_database_backup(database, backup_directory, deployed_revision, {
    staged_copy,
  });
  new InstallationRecord({ data_directory, attempt_id }).snapshot_taken(snapshot, {
    catch_up: (performance.now() - started) / 1000,
  });
}
