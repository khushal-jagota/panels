import { constants } from 'node:os';
import koffi from 'koffi';

export const libc = koffi.load(
  process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
);
export const native_library = (path: string) => koffi.load(path);
/** The error number of the last call of `libc` on this thread. */
export const native_errno = (): number => koffi.errno();
const native_flock = libc.func('int flock(int fd, int operation)');
const flags = { exclusive: 2, 'try-exclusive': 2 | 4, unlock: 8 } as const;

export function flock(descriptor: number, operation: keyof typeof flags): number {
  for (;;) {
    if (native_flock(descriptor, flags[operation]) === 0) return 0;
    const errno = native_errno();
    if (errno !== constants.errno.EINTR) return errno;
  }
}

export function exchange_names(left: string, right: string): void {
  // Darwin RENAME_SWAP and Linux RENAME_EXCHANGE both have value 2.
  const result =
    process.platform === 'darwin'
      ? libc.func('int renamex_np(const char *, const char *, unsigned int)')(left, right, 2)
      : libc.func('int renameat2(int, const char *, int, const char *, unsigned int)')(
          -100,
          left,
          -100,
          right,
          2,
        );
  if (result !== 0)
    throw new Error(`Unable to atomically convert the installed home (errno ${native_errno()})`);
}
