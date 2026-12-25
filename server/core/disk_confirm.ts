import { constants } from 'node:os';
import { getSystemErrorName } from 'node:util';
import koffi from 'koffi';

const darwin = process.platform === 'darwin';
const libc = koffi.load(darwin ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
const F_FULLFSYNC = 51;
const [fsync, fcntl, syncfs] = darwin
  ? [libc.func('int fsync(int)'), libc.func('int fcntl(int, int, ...)'), null]
  : [null, null, libc.func('int syncfs(int)')];

function checked(syscall: string, call: () => number): void {
  while (call() === -1) {
    const errno = koffi.errno();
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
  if (fcntl) checked('fcntl(F_FULLFSYNC)', () => fcntl(descriptor, F_FULLFSYNC, 'int', 0));
  else checked('syncfs', () => syncfs(descriptor));
}
