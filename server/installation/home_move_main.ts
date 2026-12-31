/** Runs the list of one move to its end, as a service of its own. The home starts it, or a person. */
import '../core/take_settings.ts';
import { realpathSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { run_home_move } from './home_move.ts';
import { home_move_service, unit_control } from './home_move_service.ts';
import { production_home_control_dependencies } from './production.ts';
import { refusal_words } from './refusal_words.ts';

export async function home_move_main(folder: string): Promise<number> {
  const child_processes = new ChildProcesses(),
    controller = new AbortController();
  // The next start goes on, so a stop needs no cleanup.
  const stop = () => {
    controller.abort(new Error('The move was interrupted. Its next start goes on.'));
    child_processes.seal();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const control = {
      ...(await production_home_control_dependencies({
        child_processes,
        signal: controller.signal,
        deadline: null,
      })),
      any_folder: true,
    };
    const other_units = unit_control(control.host, control.execution);
    const result = await run_home_move(folder, { control, other_units });
    console.log(result);
    // Without its file, the service does not start again.
    const { path, name } = home_move_service(control.host);
    if (control.host.system === 'linux') await other_units.disable(name);
    rmSync(path, { force: true });
    return 0;
  } catch (error) {
    console.error(`The move stopped: ${refusal_words(error)}`);
    return 1;
  } finally {
    child_processes.seal();
    await child_processes.settled();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
const [folder] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  process.exitCode = folder === undefined ? 2 : await home_move_main(folder);
