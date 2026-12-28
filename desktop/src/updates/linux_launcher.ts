import { execFileSync } from 'node:child_process';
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

async function launch() {
  delete process.env.ELECTRON_RUN_AS_NODE;
  let versions: LinuxVersions;
  try { versions = new LinuxVersions(); }
  catch { return fallback(); }
  const pid = versions.owner;
  if (pid) {
    const until = Date.now() + 30_000;
    while (running(pid)) {
      if (Date.now() >= until) {
        execFileSync('/usr/bin/gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications',
          '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.Notify',
          'Regular Staff', '0', program, 'Regular Staff is still closing',
          'Close Regular Staff and open it again to finish the update.', '[]', '{}', '0']);
        return;
      }
      await wait(100);
    }
  }
  try {
    if (pid) {
      // A second menu launch can finish the handoff while this process waits.
      versions = new LinuxVersions();
      if (versions.owner !== pid) return;
    }
    const path = join(versions.select(), program);
    process.execve!(path, [path], process.env);
  } catch { fallback(); }
}

function fallback() {
  const path = join(packaged, program);
  process.execve!(path, [path, '--update-folder-error'], process.env);
}

void launch();
