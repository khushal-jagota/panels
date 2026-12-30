/** `hermes acp` leaves a process with the login. It stays for ten minutes after the last chat. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { text } from 'node:stream/consumers';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { spawn_owned_process } from '../../lifecycle/owned_processes.ts';
import type { ExecutorDriverHost } from '../core/executor.ts';

type Host = Pick<ExecutorDriverHost, 'executable' | 'child_processes'>;
const STOP_LIMIT_MS = 10_000;
const COMMAND_LIMIT_MS = 30_000;
/** A process that starts writes its log at once and its number some seconds later. */
const START_LIMIT_MS = 20_000;
/** In an older Hermes, the stop command with another home can stop the service of the person. */
const STOPS_ONLY_ITS_HOME = [1, 1, 1];

function process_number(home: string): number | null {
  try {
    const { pid } = JSON.parse(readFileSync(join(home, 'gateway.pid'), 'utf8'));
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}
export class PreviousReading extends Error {
  constructor() {
    super(
      'Hermes Agent still closes its last reading. Try again in some minutes, or update Hermes to 1.1.1 or later.',
    );
  }
}
const closing = new Map<string, { pid: number; started: string }>();
async function started(pid: number) {
  try {
    const { stdout } = await promisify(execFile)(
      '/bin/ps',
      ['-o', 'stat=,lstart=', '-p', String(pid)],
      { timeout: 2000, env: { LC_ALL: 'C' } },
    );
    return stdout.trim().match(/^[^Z\s]\S*\s+(.+)$/)?.[1];
  } catch {
    return undefined;
  }
}
export async function before_model_read(account: string) {
  const prior = closing.get(account);
  if (!prior) return;
  if ((await started(prior.pid)) === prior.started) throw new PreviousReading();
  closing.delete(account);
}
/** Keep the process identity after the temporary folder goes away. Never signal that number. */
export async function finish_model_read(
  account: string,
  folder: string,
  stop: () => Promise<void>,
) {
  try {
    await stop();
  } catch (error) {
    const pid = process_number(folder);
    const start = pid && (await started(pid));
    if (pid && start) closing.set(account, { pid, started: start });
    throw error;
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
/** The number can belong to another program now, also to the Hermes of the person. */
function runs_with(home: string, pid: number): boolean {
  try {
    const name = 'HERMES_HOME=';
    const settings = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
    const its_home = settings.find((setting) => setting.startsWith(name))?.slice(name.length);
    return !!its_home && realpathSync(its_home) === realpathSync(home);
  } catch {
    return false;
  }
}
function can_still_start(home: string): boolean {
  const changed_at = (file: string) =>
    statSync(join(home, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const started_at = changed_at('logs/gateway-stdio.log');
  return started_at > changed_at('.clean_shutdown') && Date.now() - started_at < START_LIMIT_MS;
}
const did_not_stop = () => new Error('The background process of Hermes Agent did not stop.');

/** It throws if the process of this home did not end. It ends no process of another home. */
export async function stop_background_process(
  host: Host,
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
  if (process.platform !== 'linux') return stop_with_hermes(host, environment, pid, stop_options);
  if (!runs_with(home, pid)) return;
  process.kill(pid, 'SIGTERM');
  const limit = Date.now() + STOP_LIMIT_MS;
  while (runs_with(home, pid)) {
    if (Date.now() >= limit || is_late()) throw did_not_stop();
    await pause(50);
  }
}

/** A Mac does not show the home of a process, and launchd can start a killed one again. */
async function stop_with_hermes(
  { executable, child_processes }: Host,
  environment: Readonly<Record<string, string>>,
  pid: number,
  stop_options: () => StopOptions | undefined,
): Promise<void> {
  const hermes = async (...args: string[]) => {
    const command = await spawn_owned_process([executable, ...args], {
      child_processes,
      environment,
      working_directory: environment.HERMES_HOME!,
      close_stdin: true,
    });
    command.child.stderr.resume();
    const limit = setTimeout(() => command.signal('SIGKILL'), COMMAND_LIMIT_MS);
    try {
      return await text(command.child.stdout);
    } finally {
      clearTimeout(limit);
      await command.stop(stop_options());
    }
  };
  const version = /(\d+)\.(\d+)\.(\d+)/
    .exec(await hermes('--version'))
    ?.slice(1)
    .map(Number);
  const difference = version?.map((part, index) => part - STOPS_ONLY_ITS_HOME[index]!);
  if (!difference || (difference.find((part) => part !== 0) ?? 0) < 0)
    throw new Error(
      'Hermes Agent still runs with this login. This version cannot end only its own process.',
    );
  const answer = await hermes('gateway', 'stop', '--yes');
  if (is_alive(pid) && !answer.includes('No gateway running')) throw did_not_stop();
}
