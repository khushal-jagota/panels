/** Reads one request on stdin and prints one answer as one line of JSON. */
import '../core/take_settings.ts';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { control_home, home_control_request } from './home_control.ts';
import { production_home_control_dependencies } from './production.ts';
import { refusal_words } from './refusal_words.ts';

export async function home_control_main(): Promise<number> {
  const child_processes = new ChildProcesses(),
    controller = new AbortController();
  // Each step can run again, so an interrupted request needs no cleanup.
  const stop = () => {
    controller.abort(new Error('The request was interrupted. Start it again to go on.'));
    child_processes.seal();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    const request = home_control_request(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const deps = await production_home_control_dependencies({
      child_processes,
      signal: controller.signal,
      deadline: null,
    });
    console.log(JSON.stringify(await control_home(request, deps)));
    return 0;
  } catch (error) {
    console.error(`Home control stopped: ${refusal_words(error)}`);
    return controller.signal.aborted ? 130 : 1;
  } finally {
    child_processes.seal();
    await child_processes.settled();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
// After an update, the app folder of a home is a link.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  process.exitCode = await home_control_main();
