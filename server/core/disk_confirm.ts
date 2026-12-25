import { constants } from 'node:os';
import { getSystemErrorName } from 'node:util';
import { libc, native_errno } from './locks/flock.ts';

const darwin = process.platform === 'darwin';
const F_FULLFSYNC = 51;
// Some file systems, such as network folders, have no full flush. Then fsync is the strongest one.
const NO_FULL_FLUSH = [constants.errno.ENOTSUP, constants.errno.ENOTTY, constants.errno.EINVAL];
const [fsync, fcntl, syncfs] = darwin
  ? [libc.func('int fsync(int)'), libc.func('int fcntl(int, int, ...)'), null]
  : [null, null, libc.func('int syncfs(int)')];

function checked(syscall: string, call: () => number): void {
  while (call() === -1) {
    const errno = native_errno();
    if (errno === constants.errno.EINTR) continue;
    const code = getSystemErrorName(-errno);
    throw Object.assign(new Error(`${syscall} failed: ${code}`), { code, errno: -errno, syscall });
  }
}

/**
 * Many written files and folders reach the disk with one wait: call `written` for each of them,
 * then `confirm_disk` once. After that, a power loss keeps them all.
 */
export function written(descriptor: number): void {
  // Node's own sync also flushes the drive, which is the slow part. The volume call of macOS,
  // fsync_volume_np, drops write errors, so each file gives its own error here.
  if (fsync) checked('fsync', () => fsync(descriptor));
}
/**
 * Linux reports only the write errors since this descriptor was opened, so open it before the
 * first write. It must be on the file system of the files.
 */
export function confirm_disk(descriptor: number): void {
  if (syncfs) return checked('syncfs', () => syncfs(descriptor));
  try {
    checked('fcntl(F_FULLFSYNC)', () => fcntl(descriptor, F_FULLFSYNC, 'int', 0));
  } catch (error) {
    if (!NO_FULL_FLUSH.includes(-(error as NodeJS.ErrnoException).errno!)) throw error;
    checked('fsync', () => fsync(descriptor));
  }
}
