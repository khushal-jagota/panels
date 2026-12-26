/** `hermes acp` leaves a process with the login. It stays for ten minutes after the last chat. */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { text } from 'node:stream/consumers';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { spawn_owned_process } from '../../lifecycle/owned_processes.ts';
import type { ExecutorDriverHost } from '../core/executor.ts';

const STOP_LIMIT_MS = 30_000;
/** A process that starts writes its log at once and its number some seconds later. */
const START_LIMIT_MS = 20_000;

function process_number(home: string): number | null {
  try {
    const { pid } = JSON.parse(readFileSync(join(home, 'gateway.pid'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}
function is_alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
function can_still_start(home: string): boolean {
  const changed_at = (file: string) =>
    statSync(join(home, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const started_at = changed_at('logs/gateway-stdio.log');
  return started_at > changed_at('.clean_shutdown') && Date.now() - started_at < START_LIMIT_MS;
}

/** It throws if the process of this home did not end. */
export async function stop_background_process(
  { executable, child_processes }: Pick<ExecutorDriverHost, 'executable' | 'child_processes'>,
  environment: Readonly<Record<string, string>>,
  stop_options: () => StopOptions | undefined = () => undefined,
): Promise<void> {
  const is_late = () => performance.now() / 1000 >= (stop_options()?.deadline ?? Infinity);
  const home = environment.HERMES_HOME!;
  let pid = process_number(home);
  while (pid === null && can_still_start(home) && !is_late()) {
    await pause(250);
    pid = process_number(home);
  }
  if (pid === null || !is_alive(pid)) return;
  // Hermes checks that the number still belongs to its own process.
  const stop = await spawn_owned_process([executable, 'gateway', 'stop', '--yes'], {
    child_processes,
    environment,
    working_directory: home,
    close_stdin: true,
  });
  stop.child.stderr.resume();
  const limit = setTimeout(() => stop.signal('SIGKILL'), STOP_LIMIT_MS);
  try {
    const answer = await text(stop.child.stdout);
    if (is_alive(pid) && !answer.includes('No gateway running'))
      throw new Error('The background process of Hermes Agent did not stop.');
  } finally {
    clearTimeout(limit);
    await stop.stop(stop_options());
  }
}
