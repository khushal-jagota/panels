import '../../core/take_settings.ts';
import { retain_update_snapshot } from '../backup/evidence.ts';
import { assert_test_database_path } from '../../core/test_paths.ts';
import { expand_path } from '../paths.ts';
import { InstallationRecord } from './installer/record.ts';
const args = process.argv.slice(2);
if (args.length !== 5) {
  process.stderr.write(
    'expected snapshot, backup directory, live database, data directory and attempt\n',
  );
  process.exitCode = 1;
} else {
  const [snapshot, backup_directory, database, data_directory, attempt_id] = args as [
    string,
    string,
    string,
    string,
    string,
  ];
  for (const path of [snapshot, backup_directory, database, data_directory]) {
    assert_test_database_path(path);
    assert_test_database_path(expand_path(path));
  }
  const record = new InstallationRecord({ data_directory, attempt_id });
  const taken = record.read();
  if (taken.attempt_id !== attempt_id || taken.backup !== snapshot)
    throw new Error('The recorded snapshot changed');
  const start = performance.now();
  await retain_update_snapshot(backup_directory, snapshot);
  record.snapshot_timed({ retention: (performance.now() - start) / 1000 });
}
