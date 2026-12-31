/** Finds the release that an update replaces, and keeps the agents that this account runs from it. */
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  carried_agent_folders,
  keep_release_agents,
} from '../../../conversation/snapshot/keep_release_copy.ts';
import { SubprocessBackendProbeEnvironment } from '../../../conversation/snapshot/environment.ts';
import { LINUX_EXECUTOR_ENTRYPOINT } from '../../../environments/linux_executor/configuration.ts';
import { linux_executor_path } from '../../../environments/linux_executor/logic/paths.ts';
import { HOME_MACHINE_ENTRYPOINT } from '../../../installation/configuration.ts';
import { RELEASE_AGENTS } from '../../../environments/release/agents.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import type { MacRuntimeSelection } from '../../wire.generated.ts';
import { KEEP_RELEASE_AGENTS_TIMEOUT_SECONDS } from '../configuration.ts';

async function keep(previous_environment: Readonly<NodeJS.ProcessEnv>): Promise<void> {
  if (!carried_agent_folders(previous_environment).some((folder) => existsSync(folder))) return;
  const owner = new ChildProcesses();
  const children = new OneShotChildren(owner);
  const commands = new SubprocessBackendProbeEnvironment(children, previous_environment);
  try {
    await keep_release_agents({
      previous_environment,
      commands,
      signal: AbortSignal.timeout(KEEP_RELEASE_AGENTS_TIMEOUT_SECONDS * 1000),
    });
  } finally {
    await commands.shutdown();
    children.seal();
    owner.seal();
    await Promise.all([children.settled(), owner.settled()]);
  }
}

/** The runtime that a machine's service starts, from the command of its supervisor. */
export function runtime_of_command(command: readonly string[]): string {
  // A joined machine and a home's own machine start from different files.
  for (const entrypoint of [LINUX_EXECUTOR_ENTRYPOINT, HOME_MACHINE_ENTRYPOINT]) {
    const entry = command.find((word) => word.endsWith('/' + entrypoint));
    if (entry !== undefined) return entry.slice(0, -entrypoint.length - 1);
  }
  throw new Error('Cannot find the runtime that this update replaces.');
}

/** Runs in the new runtime while the previous one can still continue. */
export async function keep_agents_of_previous_runtime(
  root: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<void> {
  // A Mac's service names the folder of its first install, whichever runtime runs.
  if (process.platform !== 'linux') return keep(environment);
  const selection = await readFile(join(root, 'updates/selection.json'), 'utf8').then(
    (text) => JSON.parse(text) as MacRuntimeSelection,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
  // A machine that never updated runs what its supervisor started from.
  const runtime =
    selection?.runtime_path ??
    runtime_of_command((await readFile(`/proc/${process.ppid}/cmdline`, 'utf8')).split('\0'));
  await keep({
    ...environment,
    REGULAR_STAFF_APP_ROOT: runtime,
    PATH: linux_executor_path(runtime, process.execPath, environment.HOME ?? homedir()),
  });
}

/** A home from before homes had machine code ran its agents from its own release. */
export async function keep_agents_of_previous_home(
  root: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<void> {
  if (existsSync(join(root, 'machine/runtime'))) return;
  const releases = await Promise.all(
    (await readdir(root))
      .filter((name) => name.startsWith('.release-'))
      .map((name) => join(root, name))
      .filter((release) => existsSync(join(release, RELEASE_AGENTS, '.bin')))
      .map(async (release) => ({ release, time: (await stat(release)).mtimeMs })),
  );
  const newest = releases.sort((a, b) => b.time - a.time)[0]?.release;
  if (newest === undefined) return;
  const folders = (environment.PATH ?? '')
    .split(delimiter)
    .filter((folder) => !folder.endsWith(`/${RELEASE_AGENTS}/.bin`));
  await keep({
    ...environment,
    REGULAR_STAFF_APP_ROOT: newest,
    PATH: [...folders, join(newest, RELEASE_AGENTS, '.bin')].join(delimiter),
  });
}
