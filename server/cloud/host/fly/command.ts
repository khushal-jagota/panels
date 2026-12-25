/** Runs one command in a box. Only the WebSocket of Fly takes an input for a command. */
import type { ScriptResult } from '../contracts.ts';
import { BoxRefusal } from '../contracts.ts';
import type { FlyApi } from './api.ts';
import { box_path } from './api.ts';

/** The first byte of each message says what the message is. */
const STREAM = { input: 0, output: 1, errors: 2, exit: 3, end_of_input: 4 } as const;
const MESSAGE_BYTES = 64 * 1024;

export async function run_command(
  api: FlyApi,
  name: string,
  command: readonly string[],
  input: AsyncIterable<Buffer> | Iterable<Buffer>,
): Promise<ScriptResult> {
  const query = new URLSearchParams(command.map((argument) => ['cmd', argument]));
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let ended: Promise<number> | undefined;
  const socket = await api.socket(`${box_path(name)}/exec?${query}`, (opening) => {
    ended = new Promise((resolve, reject) => {
      opening.on('message', (data, is_binary) => {
        if (!is_binary) return;
        const message = data as Buffer;
        if (message[0] === STREAM.output) stdout.push(message.subarray(1));
        else if (message[0] === STREAM.errors) stderr.push(message.subarray(1));
        else if (message[0] === STREAM.exit) resolve(message[1] ?? 0);
      });
      opening.once('close', () =>
        reject(
          new BoxRefusal(
            'busy',
            'The connection to the cloud computer ended before its command did.',
          ),
        ),
      );
    });
    // A refused socket also closes, and then nobody waits for the command.
    ended.catch(() => undefined);
  });
  const send = (stream: number, data: Buffer): Promise<void> =>
    new Promise((resolve, reject) =>
      socket.send(Buffer.concat([Buffer.of(stream), data]), (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  let finished = false;
  const exit = ended!.finally(() => (finished = true));
  exit.catch(() => undefined);
  try {
    for await (const data of input)
      for (let start = 0; start < data.length && !finished; start += MESSAGE_BYTES)
        // A command that ends early closes the socket. Its exit code says more than this failure.
        await send(STREAM.input, data.subarray(start, start + MESSAGE_BYTES)).catch(
          () => undefined,
        );
    if (!finished) await send(STREAM.end_of_input, Buffer.alloc(0)).catch(() => undefined);
    return {
      exit_code: await exit,
      stdout: Buffer.concat(stdout).toString(),
      stderr: Buffer.concat(stderr).toString(),
    };
  } finally {
    socket.terminate();
  }
}
