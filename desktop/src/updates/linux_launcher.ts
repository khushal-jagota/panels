import { spawnSync } from 'node:child_process';
import { readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { LinuxVersions, packaged, program } from './linux_versions';

function running(pid: number) {
  try {
    if (statSync(`/proc/${pid}`).uid !== process.getuid!()) return false;
    return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '').endsWith('/' + program);
  } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

function stopPending(versions: LinuxVersions, pid: number) {
  const path = versions.pendingProgram;
  if (!path || pid === process.ppid || pid === process.pid) return false;
  try {
    if (versions.owner !== pid || statSync(`/proc/${pid}`).uid !== process.getuid!() ||
        readlinkSync(`/proc/${pid}/exe`) !== path) return false;
    process.kill(pid, 'SIGKILL');
    return true;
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
      const stopped = LinuxVersions.locked(current => current.owner !== pid ||
        !running(pid) || stopPending(current, pid));
      if (!stopped) {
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
