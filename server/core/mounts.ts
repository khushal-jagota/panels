import { readFile } from 'node:fs/promises';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';

export interface Mount {
  readonly path: string;
  /** Such as `ext4` or `apfs`. */
  readonly kind: string;
}
/** Every mount, in the order of the system: a later one hides an earlier one at the same path. */
export async function read_mounts(processes: OwnedChildProcesses): Promise<Mount[]> {
  if (process.platform === 'linux')
    return (await readFile('/proc/self/mountinfo', 'utf8'))
      .trimEnd()
      .split('\n')
      .flatMap((line) => {
        const [before, after] = line.split(' - ');
        const path = before
          ?.split(' ')[4]
          ?.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
        const kind = after?.split(' ')[0];
        return path && kind ? [{ path, kind }] : [];
      });
  if (process.platform !== 'darwin') return [];
  const output = await new Promise<string>((resolve, reject) => {
    const child = processes.spawn('/sbin/mount', [], {
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    });
    let text = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.stdout!.on('data', (chunk) => {
      text += String(chunk);
    });
    let failure: Error | undefined;
    child.once('error', (error) => {
      failure = error;
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (failure) reject(failure);
      else if (code === 0) resolve(text);
      else reject(new Error('Cannot read the disks of this Mac'));
    });
  });
  return output.split('\n').flatMap((line) => {
    const match = /.+ on (.+) \(([^,)]+).+\)/.exec(line);
    return match ? [{ path: match[1]!, kind: match[2]! }] : [];
  });
}
