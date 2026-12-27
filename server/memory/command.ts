/** Runs a program to its end, and finds a free port. The brain and the Mac part use it. */
import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../lifecycle/owned_processes.ts';

const COMMAND_LIMIT_SECONDS = 600;

export interface CommandResult {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}
export class MemoryCommandFailed extends Error {
  constructor(program: string, { code, out, err }: CommandResult) {
    super(
      `${program} ended with ${code ?? 'a signal'}: ${(err.trim() || out.trim()).slice(-2000)}`,
    );
  }
}
export type Environment = Readonly<Record<string, string>>;

/** `node:readline` also ends a line at U+2028, which the text of a page can hold. */
function each_line(read: (line: string) => void): (text: string) => void {
  let rest = '';
  return (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    for (const line of lines) read(line);
  };
}
export async function run_command(
  children: Pick<OwnedChildProcesses, 'spawn'>,
  argv: readonly string[],
  environment: Environment,
  options: {
    readonly limit_seconds?: number | null;
    readonly signal?: AbortSignal;
    /** Gets each line of the output as it comes. The output is then not kept. */
    readonly on_output_line?: (line: string) => void;
    /** Gets each line of the messages as it comes. */
    readonly on_message_line?: (line: string) => void;
  } = {},
): Promise<CommandResult> {
  options.signal?.throwIfAborted();
  const child = children.spawn(argv[0]!, argv.slice(1), {
    env: { ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  const { on_output_line, on_message_line } = options;
  child
    .stdout!.setEncoding('utf8')
    .on('data', on_output_line ? each_line(on_output_line) : (text: string) => (out += text));
  if (on_message_line) child.stderr!.on('data', each_line(on_message_line));
  child.stderr!.setEncoding('utf8').on('data', (text: string) => (err += text));
  const stop = () => signal_child(child, 'SIGTERM');
  const limit = options.limit_seconds === undefined ? COMMAND_LIMIT_SECONDS : options.limit_seconds;
  const timer = limit === null ? undefined : setTimeout(stop, limit * 1000);
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    const { exited, closed } = child_lifetime(child);
    await exited;
    if (child.pid === undefined) throw new Error(`${argv[0]} did not start`);
    await closed;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
  }
  return { code: child.exitCode, out, err };
}

/** Below the ports that a system gives out by itself, for an address that is kept. */
export const lasting_port = () => randomInt(20_000, 30_000);
export async function free_port(wanted = 0): Promise<number> {
  const server = createServer().listen(wanted, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no free port');
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}
