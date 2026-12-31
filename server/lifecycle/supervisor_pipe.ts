import { writeSync } from 'node:fs';
import { Socket } from 'node:net';

/**
 * On Darwin, APP shares the supervisor's process group, so a terminal hangup reaches APP
 * directly.
 */
export function follow_supervisor_lifetime(): void {
  const value = process.env.REGULAR_STAFF_SERVER_SUPERVISOR_PIPE_FD;
  if (value === undefined) return;
  delete process.env.REGULAR_STAFF_SERVER_SUPERVISOR_PIPE_FD;
  const fd = Number(value);
  if (!Number.isSafeInteger(fd) || fd < 3)
    throw new Error('invalid REGULAR_STAFF_SERVER_SUPERVISOR_PIPE_FD');
  // Node marks this inherited descriptor close-on-exec at startup, so APP's children hold no copy
  // of it.
  process.on('SIGHUP', () => {});
  const pipe = new Socket({ fd, readable: true, writable: false });
  let gone = false;
  const stop = () => {
    if (gone) return;
    gone = true;
    try {
      writeSync(2, 'Regular Staff supervisor is gone; the application stops.\n');
    } catch {
      /* A dead supervisor can take APP's stderr reader with it. The stop still runs. */
    }
    process.kill(process.pid, 'SIGTERM');
  };
  pipe.on('end', stop).on('close', stop).on('error', stop);
  pipe.resume();
  pipe.unref();
}
