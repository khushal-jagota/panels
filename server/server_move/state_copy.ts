/** Runs the pause's database copy and checks in a child process that the server can end. */
import { fileURLToPath } from 'node:url';
import type { ServerStatePaths } from '../environments/server_state/contracts.ts';
import type { ServerMoveFiles } from './contracts.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../lifecycle/owned_processes.ts';

export interface StateCopyRequest {
  readonly paths: ServerStatePaths;
  /** The new database copy. Its folder exists. */
  readonly copy: string;
}
export type StateCopyResult = Pick<ServerMoveFiles, 'manifest' | 'left_out'>;
export type StateCopyResponse = StateCopyResult | { readonly error: string };
export type StateCopy = (
  request: StateCopyRequest,
  signal: AbortSignal,
) => Promise<StateCopyResult>;

const STATE_COPY_ENTRY = fileURLToPath(new URL('./state_copy_main.ts', import.meta.url));

/** Settles only after the child is gone, so the caller can then remove the copy. */
export function state_copy_in_child(
  children: OwnedOneShotChildren,
  entry = STATE_COPY_ENTRY,
): StateCopy {
  return async (request, signal) => {
    signal.throwIfAborted();
    const child = children.spawn(process.execPath, [entry, JSON.stringify(request)], {
      detached: false,
      // Its errors go to the server log: a process that cannot load sends no answer.
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    let response: StateCopyResponse | undefined;
    child.once('message', (message: StateCopyResponse) => {
      response = message;
    });
    const kill = () => signal_child(child, 'SIGKILL', false);
    signal.addEventListener('abort', kill, { once: true });
    try {
      const { exited, closed } = child_lifetime(child);
      await exited;
      // The answer can arrive after the exit. A child that never started may not close.
      if (child.pid !== undefined) await closed;
    } finally {
      signal.removeEventListener('abort', kill);
    }
    signal.throwIfAborted();
    if (response === undefined)
      throw new Error(
        `the copy process stopped without an answer (${child.signalCode ?? child.exitCode ?? 'not started'})`,
      );
    if ('error' in response) throw new Error(response.error);
    return response;
  };
}
