import '../../core/take_settings.ts';
import { update_home_command } from '../../installation/commands.ts';
/** Installer-only entry, run from the new app after the swap and before it starts. */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { create_darwin_home_io } from './darwin/service.ts';
import { read_home_job } from './darwin/jobs.ts';
import { correct_service_files } from './installer/service_files.ts';

const [root, service_unit, data_directory, attempt_id, ...rest] = process.argv.slice(2);
if (!root || !service_unit || !data_directory || !attempt_id || rest.length) {
  process.stderr.write('expected home folder, service, data folder and update attempt\n');
  process.exitCode = 1;
} else {
  const child_processes = new ChildProcesses();
  const account_home = realpathSync(process.env.HOME || homedir());
  try {
    await correct_service_files({
      system: process.platform === 'darwin' ? 'darwin' : 'linux',
      account_home,
      root,
      service_unit,
      data_directory,
      attempt_id,
      read_job: (path) =>
        read_home_job(
          path,
          create_darwin_home_io(
            { child_processes, signal: new AbortController().signal, deadline: null },
            process.env,
          ),
        ),
    });
    update_home_command(account_home, root);
  } finally {
    child_processes.seal();
    await child_processes.settled();
  }
}
