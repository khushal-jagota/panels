/** Runs the program of an agent in a private folder. Its output never reaches a log or an error. */
import { chmod, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executable_in_use } from '../../conversation/snapshot/environment.ts';
import { driver_environment } from '../../drivers/core/environment.ts';
import type { AgentDriverManifest, ProgramHost } from './contracts.ts';
import type { HomeProgram } from '../../drivers/core/own_program.ts';

const RUN_MS = 60_000;
const AGENT_HOME = 'agent';

export class ProgramFailed extends Error {}

export const program_path = (manifest: AgentDriverManifest, host: ProgramHost): string | null =>
  executable_in_use(manifest.executable, host.environment);

/** Each file of the program stays in the folder. */
export function program_environment(
  manifest: AgentDriverManifest,
  host: ProgramHost,
  folder: string,
): Record<string, string> {
  return {
    ...driver_environment(host.environment, undefined, ['LANG', 'LC_ALL', 'TMPDIR']),
    HOME: folder,
    ...(manifest.home ? { [manifest.home.environment_name]: join(folder, AGENT_HOME) } : {}),
    XDG_CONFIG_HOME: join(folder, 'config'),
    XDG_DATA_HOME: join(folder, 'data'),
    XDG_STATE_HOME: join(folder, 'state'),
    XDG_CACHE_HOME: join(folder, 'cache'),
  };
}
export async function make_private(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
    // A program can remove a temporary file of its own at this moment.
    if (entry.isFile()) await chmod(join(entry.parentPath, entry.name), 0o600).catch(() => {});
}
export function program_in(
  folder: string,
  manifest: AgentDriverManifest,
  host: ProgramHost,
): HomeProgram {
  return {
    read: (name) => readFile(join(folder, AGENT_HOME, name), 'utf8'),
    async run(...args) {
      const executable = program_path(manifest, host);
      if (executable === null) throw new ProgramFailed('The program is not on this computer.');
      const child = host.one_shot_children.spawn(executable, args, {
        cwd: folder,
        env: program_environment(manifest, host, folder),
        stdio: ['ignore', 'pipe', 'ignore'],
        signal: AbortSignal.any([AbortSignal.timeout(RUN_MS), host.one_shot_children.signal]),
        killSignal: 'SIGKILL',
      });
      let output = '';
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
      const code = await new Promise<number | null>((resolve) => {
        child.once('error', () => resolve(null));
        child.once('close', resolve);
      });
      await make_private(folder);
      if (code !== 0) throw new ProgramFailed(`The program ended with code ${code}.`);
      return output;
    },
  };
}
