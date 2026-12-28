import { spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { LinuxVersions, packaged, program } from './linux_versions';

function running(pid: number) {
  try {
    if (statSync(`/proc/${pid}`).uid !== process.getuid!()) return false;
    return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '').endsWith('/' + program);
  } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

// Field 22 distinguishes a reused process number. The command can contain spaces and parentheses.
function started(pid: number) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

function stopPending(versions: LinuxVersions, pid: number, previous?: string) {
  const path = versions.pendingProgram;
  if (!path || pid === process.ppid || pid === process.pid) return false;
  try {
    const identity = started(pid);
    if (!identity || (previous && previous !== identity) || versions.owner !== pid ||
        statSync(`/proc/${pid}`).uid !== process.getuid!() ||
        readlinkSync(`/proc/${pid}/exe`) !== path) return false;
    process.kill(pid, previous ? 'SIGKILL' : 'SIGTERM');
    return identity;
  } catch { return false; }
}

async function launch() {
  delete process.env.ELECTRON_RUN_AS_NODE;
  let owner: number | null = null;
  let until = 0;
  for (;;) {
    const versions = new LinuxVersions();
    const pid = versions.owner;
    if (!pid || !running(pid)) {
      const folder = LinuxVersions.locked(current => {
        if (current.owner && running(current.owner)) return null;
        return current.select();
      });
      if (!folder) continue;
      const path = join(folder, program);
      return process.execve!(path, [path], process.env);
    }
    if (pid !== owner) {
      owner = pid;
      until = Date.now() + 30_000;
    }
    if (Date.now() >= until) {
      const identity = LinuxVersions.locked(current => current.owner !== pid ||
        !running(pid) || stopPending(current, pid));
      if (typeof identity === 'string') {
        const deadline = Date.now() + 10_000;
        while (running(pid) && Date.now() < deadline) await wait(100);
        if (running(pid)) {
          const changed = LinuxVersions.locked(current => current.owner === pid &&
            running(pid) && !stopPending(current, pid, identity));
          if (changed) return;
        }
      } else if (!identity) {
        spawnSync('/usr/bin/gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications',
          '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.Notify',
          'Regular Staff', '0', program, 'Regular Staff is still closing',
          'Close Regular Staff and open it again to finish the update.', '[]', '{}', '0']);
        return;
      }
    }
    await wait(100);
  }
}

void launch().catch(() => {
  const path = join(packaged, program);
  process.execve!(path, [path, '--update-folder-error'], process.env);
});
